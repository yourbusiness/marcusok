---
theme: default
title: excel-exporter 核心逻辑剖析
info: |
  @marcusok/excel-exporter —— 数据规模 × 保真度 × 运行环境的导出引擎工程闭环。
routerMode: hash
transition: slide-left
drawings:
  persist: false
layout: cover
class: text-center
---

<h1 v-motion
  :initial="{ y: 28, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 640, ease: 'easeOut' } }"
>@marcusok/excel-exporter</h1>

<h3 v-motion
  :initial="{ y: 20, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 640, delay: 160, ease: 'easeOut' } }"
>数据规模 × 保真度 × 运行环境的导出引擎工程闭环</h3>

<p v-motion
  :initial="{ opacity: 0 }"
  :enter="{ opacity: 1, transition: { duration: 640, delay: 320 } }"
  class="text-slate-500"
>前端基础设施 · 内部技术分享 · 2026-12</p>

---

# 议程：沿一次导出的生命周期

<div class="grid grid-cols-2 gap-10 text-left mt-4 text-base">

<div>

1. **入口与契约**：exportExcel 包装 / 回调隔离 / 进度 0→1
2. **路由**：pickMode 行数 × 单元格数双阈值
3. **Workbook 引擎**：数据准备 / 行映射归一 / 样式与布局

</div>

<div>

4. **Fast stream 引擎**：纯 JS OOXML / 最小样式表
5. **Worker 引擎**：消息协议 / 单飞队列 / 超时
6. **失败与建模**：降级链 / 列树分解 / 格式化链

</div>

</div>

<v-click>

所有代码片段均摘自 `packages/excel-exporter/src` 真实源码（有删节）。

</v-click>

---

## 全局流程图：从 options 到字节

```mermaid {theme: 'neutral', scale: 0.72}
flowchart TD
  A["exportExcel(options)"] --> B["overlay 包装 + guardCallback 回调隔离"]
  B --> C["onProgress(0) — 每条路径恰好一次"]
  C --> D["validateInput 结构化校验"]
  D --> E["applyIndexColumn 序号列展开 + merges 平移"]
  E --> F["estimateTotalCells + pickMode 路由"]
  F --> G{"WASM 可用?"}
  G -- "否" --> H["finishWithStream 无样式兜底"]
  G -- "是" --> I{"main / worker / stream"}
  I --> J["构建 + onPhase(init / build)"]
  J --> K["onProgress(1) → 隔离下载"]
  K --> L["ExportResult: blob / engine / mode / degradedFeatures"]
```

<v-click>

**两条契约贯穿全图**：进度 `0 → … → 1`（失败/取消也发结尾 1）；失败永远返回结构化
`{ success: false, error }`，不裸 reject。

</v-click>

---

## 回调隔离 guardCallback：用户代码不能弄挂导出

```ts
function guardCallback<A extends unknown[]>(cb) {
  // 节选 index.ts
  if (!cb) return cb;
  const warn = (e) => console.warn("[excel-exporter] user callback threw", e);
  return (...args) => {
    try {
      const result = cb(...args);
      // 异步回调是第二形态：async () => … 赋给返回 void 的回调类型，
      // rejected promise 不会被同步 catch 捕到。
      // 按 thenable 判断而非 instanceof Promise —— iframe 等跨 realm
      // 的 Promise 通不过后者。
      if (
        result !== null &&
        typeof result === "object" &&
        typeof result.then === "function"
      ) {
        void result.then(undefined, warn);
      }
    } catch (e) {
      warn(e);
    }
  };
}
```

<v-click>

组件卸载后仍被调用的 onProgress 抛错 → 仅 `console.warn`，**不触发整表重建**。

</v-click>

---

## 路由核心：pickMode 源码

```ts
export const STREAM_ROW_THRESHOLD = 50_000;
export const STREAM_CELL_THRESHOLD = 1_500_000; // 单元格数
export const WORKER_ROW_THRESHOLD = 20_000;
export const WORKER_CELL_THRESHOLD = 250_000;

export function pickMode(
  mode,
  totalRows,
  totalCells,
  browser = isBrowserEnv(),
): PickedMode {
  const stream =
    totalRows >= STREAM_ROW_THRESHOLD || totalCells >= STREAM_CELL_THRESHOLD;
  const needsWorker =
    totalRows >= WORKER_ROW_THRESHOLD || totalCells >= WORKER_CELL_THRESHOLD;
  const explicit = mode ?? "auto";
  // …显式 stream / main 分支略；worker 模式在 Node 下回退 main 保样式…
  if (!browser) {
    // auto + Node/SSR：没有 Worker 全局
    return stream ? { mode: "stream", workerMode: "stream" } : { mode: "main" };
  }
  if (!needsWorker) return { mode: "main" };
  return { mode: "worker", workerMode: stream ? "stream" : "workbook" };
}
```

---

## 路由决策流程图

```mermaid {theme: 'neutral', scale: 0.72}
flowchart TD
  A["pickMode(mode, totalRows, totalCells)"] --> B{"显式 mode?"}
  B -- "stream" --> C["stream（浏览器内进 worker 执行）"]
  B -- "main" --> D["强制主线程 Workbook"]
  B -- "worker" --> E{"browser?"}
  E -- "否 Node/SSR" --> F["回退 main 保样式，不降级 stream"]
  E -- "是" --> G["worker + stream? stream : workbook"]
  B -- "auto" --> H{"browser?"}
  H -- "否" --> I{"达 stream 阈值?"}
  I -- "是" --> J["stream"]
  I -- "否" --> K["main"]
  H -- "是" --> L{"needsWorker?"}
  L -- "否" --> M["main"]
  L -- "是" --> N["worker + stream? stream : workbook"]
```

<v-click>

注意区分 `mode` 与 `engine`：`mode` 是路由选择，`engine` 才标识实际产出字节的实现
（stream 路由的字节可能由 worker 内或主线程的 fast-xlsx 写出）。

</v-click>

---

## 为什么双阈值：成本由单元格总量决定

| 规模                       | 路径        | 实测（Node 24.21） |
| -------------------------- | ----------- | ------------------ |
| 40k 行 × 50 列（200 万格） | Workbook    | ~6.3s、RSS +1.2 GB |
| 同规模                     | Fast stream | ~1s、RSS +100 MB   |
| 60k 行 × 20 列（120 万格） | stream      | ~978ms、+58 MB     |
| 20k × 100（200 万格）      | Workbook    | ~3.2s / +258 MB    |

<v-click>

行数相同、列数不同的两张表会被行数单指标送进相差一个数量级的路径。
150 万格给 100 万格（Workbook 约 1.6s）留余量，把 200 万格宽表挡在外面。

</v-click>

---
layout: section
---

<h1 v-motion
  :initial="{ y: 28, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, ease: 'easeOut' } }"
>引擎一：Workbook</h1>

<p v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, delay: 140, ease: 'easeOut' } }"
>modern-xlsx (Rust + WASM) · 完整样式路径</p>

---

## WorkbookBuilder.addSheet：数据准备流水线

```mermaid {theme: 'neutral', scale: 0.8}
flowchart LR
  A["flattenColumnTree 列树展开"] --> B["validateMerges 合并区校验"]
  B --> C["validateSheetLimits 行列上限"]
  C --> D["validateSheetName 表名"]
  D --> E["withAutoNumFormat 格式码注入"]
  E --> F["data.map 行映射 + 值归一"]
  F --> G["sheetAddAoa 批量写入"]
  G --> H["applyLayout 样式 / 布局"]
```

<v-click>

```ts
// 校验顺序即成本顺序：表名校验前移到数据映射之前——
// 非法表名此前要白付一次 O(rows×cols) 的行映射才报错
validateMerges(config, leaves.length);
validateSheetLimits(config, leaves.length, headerRowCount);
validateSheetName(config.name);
```

</v-click>

---

## 行映射与值归一：跨路径同一性的地基

```ts
const rows = config.data.map((item, rowIndex) =>
  columns.map((col) => {
    // 序号列：值由行号生成、不读 data，零数据复制
    if (columnProp(col) === INDEX_PROP) return rowIndex + start;
    const v = resolveCellFormat(col, item);
    if (typeof v === "number") return Number.isFinite(v) ? v : toStr(v);
    if (typeof v === "boolean") return v;
    // 归一后的空串 = 缺失值 → null：引擎跳格（不建 <c>），与 stream
    // 路径的 continue 语义对齐 —— 否则同一份数据跨 50k 阈值，
    // ISBLANK()/COUNTA() 类公式结果漂移
    if (typeof v === "string") {
      const s = toStr(v);
      return s === "" ? null : s;
    }
    const fallback = toStr(v); // 对象/Date/跨 realm 值统一可见字符串
    return fallback === "" ? null : fallback;
  }),
);
const aoa = [...headerGrid, ...rows];
sheetAddAoa(ws, aoa, { origin: "A1" }); // 批量 AOA：比逐格 API 快一个数量级
```

---

## applyLayout：样式优先级与索引缓存

<div class="grid grid-cols-2 gap-8 text-sm">

<div>

**优先级链（两种合并语义）**

表头：`BaseCellStyle → (列 headerStyle ?? 表 headerStyle)`
**整体替换**，不做字段合并

数据：`BaseCellStyle → dataStyle → 列 style`
**字段级深合并**（font/fill/alignment/border，numFormat 后者覆盖）

**稀疏行补齐**：含 fill/border 的列在缺失值处创建无 `<v>` 的 `<c s>`——
视觉连续且 `ISBLANK()` 语义不变

</div>

<div>

```ts
private cachedStyleIndex(style: CellStyle): number {
  // 引擎 StyleBuilder.build 每次调用都追加新 font/fill/xf
  // 记录而不去重 → 按 JSON 结构做实例级缓存
  const key = JSON.stringify(style);
  const cached = this.styleIndexCache.get(key);
  if (cached !== undefined) return cached;
  const idx = buildStyleIndex(this.wb, style);
  this.styleIndexCache.set(key, idx);
  return idx;
}
```

</div>

</div>

---

## 合并区写入线性化：O(n²) → O(n)

```ts
function addMergeRanges(ws: Worksheet, ranges: string[]): void {
  // 节选
  if (ranges.length === 0) return;
  // 引擎 addMergeCell 内部用 mergeCells.includes(range) 去重：
  // 逐条调用 O(n²)，4 万条互不重叠合并耗时 10s+
  const target = (ws as any)?.data?.worksheet?.mergeCells; // 能力探测私有结构
  if (Array.isArray(target)) {
    const seen = new Set(target);
    for (const range of ranges) {
      if (seen.has(range)) continue;
      target.push(range);
      seen.add(range);
    }
    return;
  }
  for (const range of ranges) ws.addMergeCell(range); // 兜底：引擎升级只退化性能
}
```

<v-click>

配套热路径：`refCol("BC3")` 只解析前导字母（不走 decodeCellRef 完整往返），
服务全表样式遍历的列号解析。

</v-click>

---
layout: section
---

<h1 v-motion
  :initial="{ y: 28, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, ease: 'easeOut' } }"
>引擎二：Fast stream</h1>

<p v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, delay: 140, ease: 'easeOut' } }"
>纯 JS OOXML + fflate · 无 WASM 依赖 · 高吞吐</p>

---

## Fast stream：ZIP 产物分解

```text
xlsx (zip, zipSync level 1 低压缩换吞吐)
├─ [Content_Types].xml      总是
├─ _rels/.rels              总是
├─ xl/workbook.xml          总是（sheet 名称与 rId）
├─ xl/_rels/workbook.xml.rels
├─ xl/worksheets/sheetN.xml 每 sheet（表头行 + 数据行 + mergeCells）
├─ xl/sharedStrings.xml     有字符串时（count 含重复 / uniqueCount 去重）
└─ xl/styles.xml            有日期/数字格式时 —— 最小样式表，其余全默认
```

<v-click>

**同步、整表在内存组装 XML**：牺牲理论最优内存换极低常数开销——
10 万行 × 6 列约 0.8s。这是面向"十万级行"的务实选择，也是 WASM 不可用时的兜底。

</v-click>

---

## Fast stream：单元格编码与最小样式表

<div class="grid grid-cols-2 gap-8 text-sm">

<div>

```ts
// worksheets/sheetN.xml 的单元格编码
out.push(`<c r="${ref}"${s} t="n"><v>${value}</v></c>`); // 数字
out.push(`<c r="${ref}"${s} t="b"><v>${value ? 1 : 0}</v></c>`); // 布尔
out.push(`<c r="${ref}"${s} t="s"><v>${intern(value)}</v></c>`); // 共享字符串
// 空串直接跳过：缺失 <c> 即物理空单元格，
// 避免 sharedStrings 膨胀
```

进度：每 1000 行检查 AbortSignal 并回报中间进度；
末次恰好为 1 的 checkpoint 跳过（结尾 1 只由上层发一次）。

</div>

<div>

```ts
xfFor(numFmt: string): number {
  // 每种 numFmt 一个 cellXf，自定义 id 从 164 起，全局去重
  let id = numFmtIds.get(numFmt);
  if (id === undefined) {
    id = 164 + numFmtIds.size;
    numFmtIds.set(numFmt, id);
  }
  // …
}
xml() { return numFmtIds.size === 0 ? null : /* numFmts + cellXfs */; }
```

**没有格式需求时完全不输出 styles.xml**——
字体/填充/边框保持默认，存储值与 Workbook 路径一致。

</div>

</div>

---

## 跨阈值一致性：格式语义不因路由漂移

```ts
function withAutoNumFormat(c: ColumnConfig): ColumnConfig {
  // 节选
  const spec = typeof c.format === "object" ? c.format : null;
  const nf = spec ? numFormatForSpec(spec) : null; // date/datetime/number
  if (nf && !c.style?.numFormat) {
    return { ...c, style: { ...(c.style ?? {}), numFormat: nf } };
  }
  return c; // 显式 numFormat 恒优先
}
```

<v-clicks>

- 两条路径都存**全精度值**：Workbook 注入 numFmt 显示格式；stream 经最小 styles.xml
  输出同样的 numFmt——跨过 5 万行不会"一侧舍入一侧全精度"
- 日期按 **UTC 分量**转 Excel 序列号，两路径存储与显示一致
- 缺失值统一口径：`null / undefined / 空串` 在所有 FormatSpec 分支渲染为空单元格

</v-clicks>

---
layout: section
---

<h1 v-motion
  :initial="{ y: 28, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, ease: 'easeOut' } }"
>引擎三：Worker</h1>

<p v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, delay: 140, ease: 'easeOut' } }"
>浏览器后台线程 · 单文件自包含 · 零 import</p>

---

## Worker 消息协议

```mermaid {theme: 'neutral', scale: 0.8}
sequenceDiagram
  participant M as 主线程 exportInWorker
  participant W as export.worker.js
  M->>W: { id, options(已剥离函数), wasmUrl, mode }
  W->>W: mode≠stream 且未就绪 → initWasm(wasmUrl)
  W-->>M: { id, phase: "init", duration }
  W-->>M: { id, progress }（stream 每 1000 行）
  W->>W: WorkbookBuilder 或 exportAsStream
  W-->>M: { id, phase: "build", duration }
  W-->>M: { id, ok: true, bytes, engine }（buffer 转 transferable）
  Note over W: 失败 → { id, ok: false, error }（非 Error throw 也 String 化）
```

<v-click>

**export.worker.js 单文件自包含 ESM，零 import**：浏览器模块 Worker 解析不了裸
模块说明符（import map 不作用于 WorkerGlobalScope），所有依赖构建期整体打包。

</v-click>

---

## Worker 单飞队列：剥离 payload 与超时时钟

```ts
// postMessage 之前：剥离不可克隆 / 已消费字段
function stripFunctionFormats(options: ExportOptions) {   // 节选
  const { onProgress, onPhase, overlay, signal, ...rest } = options;
  // 函数与 AbortSignal 不可结构化克隆；overlay 已由主线程消费
  // 且可能携带 DOM 值。不剥离 → 每次 postMessage 抛 DataCloneError
  // → 静默降级回主线程重建，恰好抵消 Worker 存在的意义
  return { ...rest, sheets: /* 列上的函数 format 一并移除 */ };
}

w.postMessage({ id, options, wasmUrl, mode });
// 时钟在 postMessage 之后才启动：结构化克隆是主线程成本，
// 不算 worker 处理时间；队列等待时间同样被排除
entry.timer = setTimeout(() => {
  if (active !== entry) return;      // 只结算当前请求，排队者不被连坐
  timedOutWorker.terminate();
  rejectEntry(entry, noFallbackError("…timed out (worker terminated)…"));
  dispatchNext();
}, entry.timeoutMs);
```

---

## Worker 单飞队列：取消与派发

```mermaid {theme: 'neutral', scale: 0.72}
flowchart TD
  A["enqueue(entry)"] --> B{"signal 已 aborted?"}
  B -- "是" --> C["立即 reject AbortError"]
  B -- "否" --> D["注册 abort 监听 + 入队"]
  D --> E["dispatchNext"]
  E --> F{"active 空闲 且 队列非空?"}
  F -- "是" --> G["取队首（跳过已取消）→ 复用/新建 Worker"]
  G --> H["postMessage 后启动超时定时器"]
  H --> I{"abort（排队中）"}
  I -- "是" --> J["从队列移除并 reject"]
  H --> K{"abort（当前 active）"}
  K -- "是" --> L["terminate 当前 Worker → reject → dispatchNext 新 Worker"]
  H --> M{"超时"}
  M -- "是" --> N["terminate → noFallbackError 直接失败"]
```

<v-click>

**超时即快速失败**：Worker 挂死或单次负载超限时，主线程重跑同样冻结——
标记 `noFallback`，由调用方重试（重建新 Worker）、调大超时或拆分输入。

</v-click>

---

## 降级链与失败语义

```mermaid {theme: 'neutral', scale: 0.72}
flowchart TD
  A["浏览器 worker 尝试"] --> B{"结果?"}
  B -- "成功" --> C["返回 engine / mode"]
  B -- "用户取消" --> D["结构化 AbortError，不进降级链"]
  B -- "超时 / terminate" --> E["noFallbackError 直接失败"]
  B -- "其他失败" --> F{"worker 内是?"}
  F -- "workbook" --> G["主线程重跑 Workbook（保样式）"]
  F -- "stream" --> H["主线程重试是同一实现 → 失败即终态"]
  G --> I{"仍失败?"}
  I -- "是" --> J["finishWithStream 兜底"]
  I -- "否" --> C
  J --> K["success:true + error 标记降级原因（degradedFeatures）"]
  A2["主线程 main 失败"] --> J
```

---
layout: section
---

<h1 v-motion
  :initial="{ y: 28, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, ease: 'easeOut' } }"
>数据建模与一致性</h1>

<p v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, delay: 140, ease: 'easeOut' } }"
>列树 · 序号列 · 格式化链</p>

---

## flattenColumnTree：一次展开，三路共用

<div class="text-base">

列树 `[ 订单(金额, 数量), 客户 ]` → 展开为五个产物：

</div>

| 产物             | 本例                        | 消费方           |
| ---------------- | --------------------------- | ---------------- |
| `leaves`         | 金额、数量、客户            | 三路共用的数据列 |
| `headerRowCount` | 2                           | 行映射起点       |
| `headerGrid`     | 2×3 文本矩阵（覆盖处 null） | 表头行写出       |
| `headerCells`    | 每格锚点 + span             | 表头样式         |
| `headerMerges`   | A1:B1、C1:C2                | `<mergeCell>`    |

<v-click>

叶子列 `rowSpan = H - depth`（向下占满）、分组列 `colSpan = 叶子数`（后序记忆化）；
`assertAcyclic` 用 visiting/visited 双集合同时拦**环**与**同一列对象复用两次**
（菱形复用会静默生成重复数据列）。纯平表头（H=1）不产生任何 merge，字节与旧版一致。

</v-click>

---

## 序号列：保留字段与展开时机

```ts
export const INDEX_PROP = "__index__"; // 保留字段（legacy key 别名同保留）

export function applyIndexColumn(sheet: SheetConfig) {
  // 节选
  if (!sheet.indexColumn) return sheet;
  // 用户自带的 __index__ 一律报错：该列的值由行号生成、永不读 data，
  // 撞名 = 数据被静默顶替而 success 仍为 true
  assertNoReservedIndexProp(flattenColumnTree(sheet.columns).leaves);
  const column = { prop: INDEX_PROP, label: opt.label ?? "序号" };
  return {
    ...sheet,
    columns: [column, ...sheet.columns],
    // merges 相对数据区定位；序号列插入后所有列右移一位，
    // 用户 merges 同步 +1 才仍指向原目标
    merges: sheet.merges?.map((m) => ({ ...m, col: m.col + 1 })),
  };
}
```

<v-click>

在 `exportExcelCore` 校验后、路由前**只展开一次**——worker / stream 路由拿到的
sheets 已含虚拟列，构建器只需特判 INDEX_PROP。

</v-click>

---

## 格式化链与缺失值口径

```ts
export function resolveCellFormat(col, item): unknown {
  // 三行主链
  const raw = item == null ? undefined : item[columnProp(col) ?? ""];
  if (!col.format) return raw ?? "";
  if (typeof col.format === "function") return col.format(raw, item);
  return applyFormat(raw, col.format);
}

// applyFormat 的 enum 分支（各分支同一判空口径）：
if (value == null || isBlankString(value)) return ""; // 缺失值不落 fallback
const key = toStr(value);
// Object.hasOwn 而非 spec.map[key]："constructor"/"toString" 沿原型链
// 会找到 Object.prototype 成员，绕过 fallback 写出 "function Object()…"
const mapped = Object.hasOwn(spec.map, key) ? spec.map[key] : undefined;
return mapped ?? spec.fallback ?? key;
```

---

## 判损防护：把"成功但损坏"挡在构建前

<v-clicks>

- **两套 XML 策略**：配置类字符串（表名 / font.name / numFormat）被清洗会改业务语义
  → `assertXmlSafeText` 报错并给出码点；数据文本统一 `sanitizeXmlText` 清洗，两路径一致
- **validateMerges**：一遍扫描做形状/越界检查，按 (row,col) 排序 + 按 endRow 淘汰的
  最小堆维护活动集合——旧实现 O(n²) 在 4 万条合并上约 1s（可被用户输入触发的算法级 DoS 面）
- **非有限数字**（NaN/Infinity）不能作为 xsd:double 写入 → 可见字符串
- **Excel 硬上限**（行 1,048,576 / 列 16,384）、表名规则、样式枚举、FormatSpec 形状：
  入口与构建器双向拦截

</v-clicks>

---

## 性能基准（真实 Chrome / Node 24.21）

| 规模                      | 路径               | 实测          |
| ------------------------- | ------------------ | ------------- |
| 10,000 行 × 6 列          | auto / Workbook    | ~120ms        |
| 50,000 行 × 6 列          | auto / Fast stream | ~400ms        |
| 100,000 行 × 6 列         | auto / Fast stream | ~780ms        |
| 100,000 行 × 6 列         | Workbook 遗留路径  | 17.5s（悬崖） |
| 100k × 6 克隆 postMessage | Worker 序列化      | ~94ms         |

<v-click>

性能基线本地阈值即产品 SLA（`SLACK = 1`），CI / pre-push 关闭，发版流水线 `PERF_SLACK=4` 作数量级回归门。

</v-click>

---

## 核心设计取舍

| 取舍                   | 选择                          | 代价                                      |
| ---------------------- | ----------------------------- | ----------------------------------------- |
| 样式完整 vs 大文件吞吐 | 阈值内 WASM，超阈值纯 JS      | 跨阈值丢样式，`degradedFeatures` 显式暴露 |
| 主线程 vs Worker       | ≥ 20k 行或 ≥ 25 万格进 Worker | 一次结构化克隆成本；共享 Worker 串行化    |
| 严格校验 vs 宽容输出   | 配置类拒绝、数据类清洗        | 消灭"success 但 Excel 报损坏"             |
| 函数格式 vs FormatSpec | FormatSpec 可跨 Worker        | 函数格式仅主线程，Worker 剥离并告警       |

---

## 总结：竞争力是工程闭环

<v-clicks>

1. **分层清晰**：体验层（遮罩/回调/下载）与核心编排解耦，私有层隔离引擎变更
2. **多引擎互补**：modern-xlsx 保真、fast-xlsx 吞吐、Worker 抗冻结，统一契约串起
3. **语义一致性是契约**：归一、日期、进度 0→1、结构化失败、可观测字段，全部有测试守护
4. **防御式工程**：bundler、Vite dev、跨域 Worker、跨 realm 值等集成陷阱都有针对性处理

</v-clicks>

---

## 在线演示

<div class="h-100 mt-2">

<iframe src="https://yourbusiness.github.io/marcusok/zh/play" class="w-full h-full rounded border" title="excel-exporter 在线演示"></iframe>

</div>

文档站：<https://yourbusiness.github.io/marcusok/zh/play>

---
layout: section
---

<h1 v-motion
  :initial="{ y: 28, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, ease: 'easeOut' } }"
>Backup</h1>

<p v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, delay: 140, ease: 'easeOut' } }"
>常量速查 · 追问备用</p>

---

## 附录：关键常量与阈值速查

| 常量 / 默认值                   | 值                 |
| ------------------------------- | ------------------ |
| `STREAM_ROW_THRESHOLD`          | 50,000             |
| `STREAM_CELL_THRESHOLD`         | 1,500,000          |
| `WORKER_ROW_THRESHOLD`          | 20,000             |
| `WORKER_CELL_THRESHOLD`         | 250,000            |
| `INDEX_PROP`                    | `"__index__"`      |
| Excel 最大行 / 列               | 1,048,576 / 16,384 |
| 流式进度节流                    | 每 1,000 行        |
| 遮罩 `delayMs` / `minVisibleMs` | 200 / 300 ms       |
| WASM `timeoutMs` / `maxRetries` | 10,000ms / 3       |
| Worker `workerTimeoutMs`        | 120,000ms          |

---
layout: end
---

<h1 v-motion
  :initial="{ y: 24, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 600, ease: 'easeOut' } }"
>谢谢</h1>

<p v-motion
  :initial="{ opacity: 0 }"
  :enter="{ opacity: 1, transition: { duration: 600, delay: 200 } }"
  class="text-slate-500 text-xl"
>Q&A</p>
