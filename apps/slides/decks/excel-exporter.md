---
theme: default
colorSchema: dark
title: excel-exporter 核心逻辑剖析
info: |
  @marcusok/excel-exporter —— 数据规模 × 保真度 × 运行环境的导出引擎工程闭环。
routerMode: hash
transition: fade-out
drawings:
  persist: false
layout: cover
class: text-center
---

# @marcusok/excel-exporter

<p v-motion
  :initial="{ opacity: 0 }"
  :enter="{ opacity: 1, transition: { duration: 640, delay: 200 } }"
  class="text-slate-400"
>2026-12</p>

<!--
开场 30 秒定位：一个面向前端管理后台的 Excel 导出引擎。
核心主张：数据规模 × 保真度 × 运行环境三者的工程闭环，
路线由行数×单元格数自动决定，语义在所有路径间保持一致。
-->

---

## 为什么需要它：一屏看懂

<div class="grid grid-cols-2 gap-8 items-center text-sm">

<div>

- **样式保真 vs 大文件吞吐** — Workbook 到 5 万行量级后超线性悬崖：100k 行 17.5s（Chrome 6 列），Fast stream 仅 ~0.8s
- **主线程不能卡死** — 浏览器自动模式 ≥ 20k 行或 ≥ 25 万格进 Worker
- **一致性是契约** — 跨路径存储值、日期、进度 0→1、失败结果完全一致

<p class="mt-4 text-slate-400">调用方只写一份声明式配置，规模由 <code>pickMode</code> 自动选路。</p>

</div>

<div>

<div class="src">用法示例</div>

<!-- prettier-ignore -->
```ts
const result = await exportExcel({
  filename: "sales-2026",
  sheets: [{
    name: "Sales",
    indexColumn: true,
    freezeRows: 1,
    columns: [
      { prop: "product", label: "产品" },
      { prop: "revenue", label: "营收",
        format: { type: "number", decimals: 2 },
        style: StylePresets.currency },
    ],
    data: rows,
  }],
});
// result: { success, blob, engine,
//   mode, degradedFeatures? }
```

</div>

</div>

<!--
marcusok 对外 5 个业务包之一（Excel 导出；另有 Excel 预览与 Word/PDF/PPT 预览）。
这一页替代"直接进源码"：先说清它解决哪三件事、调用方怎么写。
同一份配置按规模自动走 main / worker / stream；样式换吞吐时用
degradedFeatures 显式告知调用方，而不是静默改变结果。
-->

---

## 入口地图：从业务表到导出结果

<div class="grid grid-cols-2 gap-4 text-sm compact-cards">

<div class="flex flex-col gap-2">

<div class="card">

**exportExcel(options)** — 统一导出入口

校验 → 序号列 → 自动选路（main / worker / stream）→ 下载；默认带进度遮罩

</div>

<div class="card">

**exportTable(options)** — 表格适配器

兼容 Element Plus（`prop`/`label`）、Ant Design（`dataIndex`/`title`）与旧名 `key`/`header`；支持多级表头

</div>

<div class="card">

**exportEcharts(options)** — 图表适配器

类目轴 / 饼图 / 散点转表格数据；类目轴支持 wide / long 布局

</div>

</div>

<div class="flex flex-col gap-2">

<div class="card">

**WorkbookBuilder / exportAsStream** — 低层构建器

批量写多 sheet；不自动展开 `indexColumn`（需先调 `applyIndexColumn`）；前者完整样式、后者高吞吐

</div>

<div class="card">

**StylePresets · FormatSpec** — 声明式样式与格式

8 个内置预设；可跨 Worker 的格式描述（enum / date / datetime / number / padding）

</div>

<div class="card">

**configureWasm** — 零配置默认，按需覆盖

`wasmUrl` / `workerUrl` / `timeoutMs` / `maxRetries` / `workerTimeoutMs`

</div>

</div>

</div>

<!--
听众最常问的两个入口是 exportTable（antd / Element Plus 表格）与 exportEcharts；
两者在包装层 try/catch 把适配期错误也转成结构化 { success:false, error }，
并透传共有的 mode / download / signal / overlay；exportTable 另外透传
dataStyle / indexColumn（exportEcharts 没有这两个选项）。
-->

---

## 今天讲什么

<div class="grid grid-cols-3 gap-4 mt-4">

<div class="card" v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 400, delay: 0, ease: 'easeOut' } }">

<div class="text-indigo-400 text-2xl"><mdi-rocket-launch-outline /></div>

**入口与契约**

回调隔离 · 进度 0→1 · ExportResult

</div>

<div class="card" v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 400, delay: 90, ease: 'easeOut' } }">

<div class="text-violet-400 text-2xl"><mdi-arrow-decision-outline /></div>

**路由 pickMode**

行数 × 单元格双门槛

</div>

<div class="card" v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 400, delay: 180, ease: 'easeOut' } }">

<div class="text-cyan-400 text-2xl"><mdi-file-table-box-outline /></div>

**Workbook 引擎**

完整样式路径

</div>

<div class="card" v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 400, delay: 270, ease: 'easeOut' } }">

<div class="text-indigo-400 text-2xl"><mdi-code-braces /></div>

**Fast stream**

纯 JS 高吞吐

</div>

<div class="card" v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 400, delay: 360, ease: 'easeOut' } }">

<div class="text-violet-400 text-2xl"><mdi-worker /></div>

**Worker 路径**

后台线程 · 降级链

</div>

<div class="card" v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 400, delay: 450, ease: 'easeOut' } }">

<div class="text-cyan-400 text-2xl"><mdi-shield-check-outline /></div>

**一致性契约**

列树 · 格式化 · 损坏防护

</div>

</div>

<p class="text-center text-xs text-slate-400 mt-4">主线：一份配置 → 自动选路 → 三条执行路径（两个产出引擎）→ 同一份语义</p>

<!--
代码片段多摘自 packages/excel-exporter/src 真实源码；个别为等价整理，
页内已标注（如 pickMode 的最短路合并）。深潜页放在结尾 Backup 区，按需展开。
-->

---

## 全局流程图

<div class="pipe mt-2">

<div class="prow" v-motion
  :initial="{ opacity: 0, x: -24 }"
  :enter="{ opacity: 1, x: 0, transition: { duration: 480, ease: 'easeOut' } }">

<div class="pnode">exportExcel<small>统一入口 · overlay</small></div>
<div class="parrow"><mdi-arrow-right /></div>
<div class="pnode">guardCallback<small>回调隔离</small></div>
<div class="parrow"><mdi-arrow-right /></div>
<div class="pnode">validateInput<small>校验 · 序号列</small></div>
<div class="parrow"><mdi-arrow-right /></div>
<div class="pnode">pickMode<small>双门槛路由</small></div>

</div>

<div class="pfan" v-motion
  :initial="{ opacity: 0, y: 16 }"
  :enter="{ opacity: 1, y: 0, transition: { duration: 480, delay: 200, ease: 'easeOut' } }">

<div class="pcard"><div class="pmode">main</div><div class="pdesc">主线程 Workbook<br>完整样式</div></div>
<div class="pcard"><div class="pmode">worker</div><div class="pdesc">后台线程<br>抗冻结</div></div>
<div class="pcard"><div class="pmode">stream</div><div class="pdesc">Fast stream<br>高吞吐</div></div>

</div>

<div class="text-center text-xs text-slate-400 -mt-1">需要 WASM 的路径遇 WASM 不可用 → 直接走 stream 兜底</div>

<div class="prow" v-motion
  :initial="{ opacity: 0, x: 24 }"
  :enter="{ opacity: 1, x: 0, transition: { duration: 480, delay: 360, ease: 'easeOut' } }">

<div class="pnode">onProgress(1)<small>每条路径恰好一次</small></div>
<div class="parrow"><mdi-arrow-right /></div>
<div class="pnode">隔离下载<small>失败仅告警</small></div>
<div class="parrow"><mdi-arrow-right /></div>
<div class="pnode hot">ExportResult<small>blob · engine · degradedFeatures</small></div>

</div>

</div>

<!--
出口契约：ExportResult 携带 blob/engine/mode/degradedFeatures；
下载失败只告警不降级（Blob 已在结果里）。
-->

---

<div class="h-full grid place-content-center">

<div class="statement">每条导出，恰好一次 0 → 1</div>

<div class="statement-sub">失败与取消同样收尾 —— 结构化 <code>{ success: false, error }</code>，永不裸 reject</div>

</div>

<!--
进度契约是消费方 UI 能可靠关闭的根基：
入口发一次 0；每条路径（含失败、取消、降级兜底）在 finally 语义下
恰好发一次结尾 1。worker 路径从调用起算 duration（含克隆与往返）。
-->

---

## 出口契约：ExportResult 与默认遮罩

<div class="grid grid-cols-2 gap-8 items-start text-sm">

<div>

| 字段                       | 含义                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------ |
| `success`                  | 任何失败都 resolve 为 `false`，永不裸 reject                                         |
| `blob` / `engine` / `mode` | 产物与路径；`engine` 才是实际产出字节的实现（仅 modern-xlsx / fast-xlsx）            |
| `degradedFeatures`         | stream 丢弃的特性：width / headerStyle / style / dataStyle / freezeRows / autoFilter |
| `error`                    | 失败原因；**降级成功时也携带降级原因**（先判 `success`）                             |
| `duration` / `rowCount`    | 耗时（Worker 含克隆往返）与数据行数                                                  |

</div>

<div>

**默认进度遮罩**

- 浏览器默认开启；`overlay: false` 零开销直通
- 由 `onProgress` / `onPhase` 链式驱动；Workbook 无中间进度，保持不确定态
- Node / SSR 返回空操作句柄；遮罩内部异常全部吞掉

</div>

</div>

<!--
ExportResult 的 error 是双语义：先看 success 再读 error——
success:true 且带 error 表示"降级成功"（Fallback: styles stripped...）。
同步下载失败不会触发降级：Blob 已在结果里，只告警。
-->

---

## 路由核心：pickMode

<div class="src">src/routing.ts</div>

````md magic-move
```ts
export const STREAM_ROW_THRESHOLD = 50_000;
export const STREAM_CELL_THRESHOLD = 1_500_000;
export const WORKER_ROW_THRESHOLD = 20_000;
export const WORKER_CELL_THRESHOLD = 250_000;
```

```ts
const stream =
  totalRows >= STREAM_ROW_THRESHOLD || totalCells >= STREAM_CELL_THRESHOLD;
const needsWorker =
  totalRows >= WORKER_ROW_THRESHOLD || totalCells >= WORKER_CELL_THRESHOLD;
```

```ts
const explicit = mode ?? "auto";
if (explicit === "stream") return { mode: "stream", workerMode: "stream" };
if (explicit === "main") return { mode: "main" };
// 无 Worker 环境（显式 worker / auto 共用）：按阈值回退主线程路径
if (!browser) {
  return stream ? { mode: "stream", workerMode: "stream" } : { mode: "main" };
}
if (explicit === "worker" || needsWorker) {
  return { mode: "worker", workerMode: stream ? "stream" : "workbook" };
}
return { mode: "main" };
```
````

<p class="text-xs text-slate-400 -mt-2">最短路合并展示；完整实现见 src/routing.ts</p>

<!--
关键点：workerMode 字段必须保留——index.ts 以 picked.workerMode !== "stream"
判断是否需要 WASM；丢了它，Node 的 stream 路线会被误判成需要 WASM。
无 Worker 环境下，显式 worker 与 auto 都按 stream 阈值回退主线程路径
（达阈值走 stream，否则 main 保样式），不是无条件降级无样式 stream。
非法 mode 字符串在 validateInput 阶段结构化报错。
-->

---

## 路由决策流程图

```mermaid {theme: 'base', themeVariables: { primaryColor: '#182338', primaryTextColor: '#e2e8f0', primaryBorderColor: '#6366f1', lineColor: '#64748b', fontSize: '14px' }, scale: 0.62}
flowchart LR
  A["pickMode"] --> B{"mode × 环境"}
  B -- "main" --> C["主线程 Workbook"]
  B -- "stream" --> D["浏览器 Worker / Node 主线程<br/>（均为 fast-xlsx）"]
  B -- "worker·Node / auto·Node" --> H{"达 stream 阈值?"}
  H -- "是" --> I["stream（主线程）"]
  H -- "否" --> E["main（保样式）"]
  B -- "worker·浏览器" --> F["worker（stream 或 workbook）"]
  B -- "auto·浏览器" --> J{"needsWorker?"}
  J -- "否" --> K["main"]
  J -- "是" --> F
```

`mode` 是路由选择，`engine` 才是实际产出字节的实现（仅 modern-xlsx / fast-xlsx）

<!--
产出引擎只有 modern-xlsx / fast-xlsx；Worker 是执行环境，内部跑其中之一。
显式 worker + Node：按 stream 阈值回退主线程——达阈值走 stream，否则 main
保样式。worker 不可用与负载超限是两件事。
-->

---

<div class="kicker"><mdi-speedometer /> 单元格预算的实测依据</div>

| 规模                       | 路径                            | 实测（Node 24.21） |
| -------------------------- | ------------------------------- | ------------------ |
| 40k 行 × 50 列（200 万格） | Workbook                        | ~6.3s、RSS +1.2 GB |
| 同规模                     | Fast stream                     | ~1s、RSS +58 MB    |
| 60k 行 × 20 列（120 万格） | stream                          | ~978ms、+58 MB     |
| 20k × 100（200 万格）      | Workbook 实测（auto 送 stream） | ~3.2s / +258 MB    |
| 20k × 50（100 万格）       | Workbook                        | ~1.6s              |

150 万格挡住 200 万格宽表，给 100 万格留余量

<!--
Workbook 路径成本由单元格总量决定：行数相同、列数不同的两张表，
会被行数单指标送进相差一个数量级的路径。20k×50（100 万格）约 1.6s，
仍在带样式路径的余量内。150 万格阈值把 200 万格宽表挡在 Workbook 之外。
（40k×50 stream 内存按 README 实测表取 +58MB。）
-->

---
layout: section
---

<div class="kicker"><mdi-file-table-box-outline /> Engine 01</div>

<h1 v-motion
  :initial="{ y: 28, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, ease: 'easeOut' } }"
>Workbook</h1>

<p v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, delay: 140, ease: 'easeOut' } }"
>modern-xlsx (Rust + WASM) · 完整样式</p>

---

## addSheet：数据准备流水线

```mermaid {theme: 'base', themeVariables: { primaryColor: '#182338', primaryTextColor: '#e2e8f0', primaryBorderColor: '#22d3ee', lineColor: '#64748b', fontSize: '13px' }, scale: 0.8}
flowchart LR
  A["flattenColumnTree"] --> B["validateMerges"]
  B --> C["validateSheetLimits"]
  C --> D["validateSheetName"]
  D --> E["withAutoNumFormat"]
  E --> F["行映射 + 值归一"]
  F --> G["sheetAddAoa"]
  G --> H["applyLayout"]
```

<div class="src">src/workbook-builder.ts</div>

```ts
// 校验顺序即成本顺序：表名校验前移到数据映射之前——
// 非法表名不白付一次 O(rows×cols) 的行映射
validateMerges(config, leaves.length);
validateSheetLimits(config, leaves.length, headerRowCount);
validateSheetName(config.name);
```

<!--
校验失败以结构化结果返回；流路径共用同一套校验，
避免"stream zip 成功但 Excel 打开报损坏"。
-->

---

## 行映射与值归一

<div class="src">src/workbook-builder.ts</div>

```ts {5|7-8|9-11}
const start = indexColumnStart(config);
const rows = config.data.map((item, rowIndex) =>
  columns.map((col) => {
    // 序号列：值由行号生成、不读 data，零数据复制
    if (columnProp(col) === INDEX_PROP) return rowIndex + start;
    const v = resolveCellFormat(col, item);
    if (typeof v === "number") return Number.isFinite(v) ? v : toStr(v);
    if (typeof v === "boolean") return v;
    // 空串 = 缺失值 → null：物理缺失格（不建 <c>），与 stream 跳格对齐
    const s = toStr(v); // 字符串同样清洗 XML 非法字符
    return s === "" ? null : s;
  }),
);
```

`sheetAddAoa(ws, [...headerGrid, ...rows], { origin: "A1" })` 批量写入，比逐格 API 快一个数量级

<p class="text-xs text-slate-400 -mt-1">等价整理：字符串分支与兜底分支（对象 / Date 等）同为 toStr → 空串归 null，此处合并展示</p>

<!--
归一细节：非有限数字（NaN/Infinity 非法 xsd:double）转可见字符串；
字符串同样过 toStr 清洗 XML 非法字符/孤立代理项——两条路径内容逐格一致。
字符串分支与兜底分支（对象/Date 等）同为 toStr → 空串归 null，此处合并展示。
空文本格 ISBLANK()=FALSE，跨 50k 阈值会让 COUNTA 类公式漂移。
-->

---

## applyLayout：样式合并语义 + 索引缓存

<div class="grid grid-cols-2 gap-8">

<div class="chain">

表头<br>
<b>BaseCellStyle</b> <span class="arrow">→</span> 列 headerStyle ?? 表 headerStyle<br>
<span class="text-xs text-slate-400">Base 字段级兜底；列 ↔ 表之间整体替换</span><br><br>

数据<br>
<b>BaseCellStyle</b> <span class="arrow">→</span> dataStyle <span class="arrow">→</span> 列 style<br>
<span class="text-xs text-slate-400">字段级深合并，numFormat 后者覆盖</span>

</div>

<div>

<div class="src">src/workbook-builder.ts</div>

```ts
private cachedStyleIndex(style: CellStyle) {
  // 引擎 StyleBuilder.build 每次都追加
  // 新 font/fill/xf 记录，不去重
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

<!--
稀疏行视觉补齐：含 fill/border 的列在缺失值处创建无 <v> 的 <c s>——
视觉连续且 ISBLANK() 语义不变。BaseCellStyle 必须冻结（防调用方就地
修改污染后续导出）。
-->

---
layout: section
---

<div class="kicker"><mdi-code-braces /> Engine 02</div>

<h1 v-motion
  :initial="{ y: 28, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, ease: 'easeOut' } }"
>Fast stream</h1>

<p v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, delay: 140, ease: 'easeOut' } }"
>纯 JS OOXML + fflate · 无 WASM · 避开 toBuffer 5.5 万行悬崖</p>

---

## ZIP 产物分解

`.xlsx` = ZIP 包；`zipSync` level 1 低压缩换吞吐

| 文件                         | 生成时机          | 作用                                                              |
| ---------------------------- | ----------------- | ----------------------------------------------------------------- |
| `[Content_Types].xml`        | 总是              | 类型清单：声明每个部件是什么                                      |
| `_rels/.rels`                | 总是              | 包入口指针：指向 `xl/workbook.xml`                                |
| `xl/workbook.xml`            | 总是              | 工作簿骨架：sheet 列表（名称 + `r:id`）                           |
| `xl/_rels/workbook.xml.rels` | 总是              | 关系对照表：`rId` → 各部件路径（sheet / sharedStrings / styles）  |
| `xl/worksheets/sheetN.xml`   | 每个 sheet        | 真正的数据：`<row>` / `<c>` 逐格 + `mergeCells`                   |
| `xl/sharedStrings.xml`       | 有字符串时        | 字符串池：文字只存一份，单元格写索引                              |
| `xl/styles.xml`              | 有日期/数字格式时 | 最小样式表：`numFmts` + `cellXfs`（字体 / 填充 / 边框为固定默认） |

10 万行 × 6 列 ≈ **0.8s**；无格式需求时完全不输出 styles.xml

<p class="text-sm text-slate-400 mt-2">同步整表组装 XML：以内存换吞吐；无 WASM，也是兜底路径</p>

<!--
同步、整表在内存组装 XML：放弃理论最优内存占用，换取极低常数开销。
仍是 WASM 不可用时的兜底路径（WebAssembly 不支持 → finishWithStream）。
-->

---

## 单元格编码与样式注册表

<div class="grid grid-cols-2 gap-8 text-sm">

<div>

<div class="src">src/fast-xlsx.ts · 单元格编码</div>

```ts
// 数字 / 布尔 / 共享字符串，默认样式 0 省略 s 属性
out.push(`<c r="${ref}"${s} t="n">…</c>`);
out.push(`<c r="${ref}"${s} t="b">…</c>`);
out.push(`<c r="${ref}"${s} t="s">…</c>`);
// 空串直接跳过：缺失 <c> = 物理空单元格
```

每 1000 行检查 AbortSignal 并回报中间进度

</div>

<div>

<div class="src">src/fast-xlsx.ts · 样式注册表</div>

```ts
xfFor(numFmt) {
  const existing = xfByNumFmt.get(numFmt);
  if (existing !== undefined) return existing;
  // 自定义 numFmt id 从 164 起，全局去重
  let id = numFmtIds.get(numFmt);
  if (id === undefined) {
    id = 164 + numFmtIds.size;
    numFmtIds.set(numFmt, id);
  }
  const xf = xfs.length;
  xfs.push(id); // 每个不同 numFmt 一个 cellXf
  xfByNumFmt.set(numFmt, xf);
  return xf;
}
xml() {
  if (!numFmtIds.size) return null;
  return /* 组装 numFmts + cellXfs */ "...";
}
```

</div>

</div>

<!--
共享字符串 xml:space="preserve" 保留空白；默认样式索引 0 省略 s 属性保持紧凑。
styles.xml 的可变内容只有 numFmts + cellXfs，字体/填充/边框输出固定默认项。
-->

---

## 跨阈值：存储值与格式语义不漂移

<div class="src">src/workbook-builder.ts</div>

```ts {4-5}
function withAutoNumFormat(c: ColumnConfig) {
  const spec = typeof c.format === "object" ? c.format : null;
  const nf = spec ? numFormatForSpec(spec) : null; // date/datetime/number
  if (nf && !c.style?.numFormat)
    return { ...c, style: { ...(c.style ?? {}), numFormat: nf } };
  return c; // 显式 numFormat 恒优先
}
```

<v-clicks>

- 两条路径都存**全精度值**，显示格式走同一 numFmt 语义
- 日期按 **UTC 分量**转 Excel 序列号，时区无关
- 样式与布局仍会在 stream 路径丢弃 → `degradedFeatures` 显式上报

</v-clicks>

<!--
number 规格存全精度：decimals/thousands 只是 numFmt 显示层。
stream 端最小 styles.xml 输出同样格式码 → 跨 5 万行不出现
"一侧舍入一侧全精度"或"一侧有千分位一侧没有"。
不漂移的是存储值 + numFmt；border/fill/freezeRows 等仍随 stream 丢弃。
-->

---
layout: section
---

<div class="kicker"><mdi-worker /> Path 03</div>

<h1 v-motion
  :initial="{ y: 28, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, ease: 'easeOut' } }"
>Worker</h1>

<p v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, delay: 140, ease: 'easeOut' } }"
>后台线程执行环境 · 内部跑 Workbook 或 Fast stream · 零 import</p>

---

## 消息协议

```mermaid {theme: 'base', themeVariables: { primaryColor: '#182338', primaryTextColor: '#e2e8f0', primaryBorderColor: '#22d3ee', lineColor: '#64748b', fontSize: '14px', actorBkg: '#182338', actorBorder: '#6366f1', actorTextColor: '#e2e8f0' }, scale: 0.62}
sequenceDiagram
  participant M as 主线程 exportInWorker
  participant W as export.worker.js
  M->>W: { id, options, wasmUrl, mode }
  W->>W: 需要 WASM 时 initWasm
  W-->>M: { id, phase: "init", duration }
  W-->>M: { id, progress }（每 1000 行）
  W-->>M: { id, phase: "build", duration }
  W-->>M: { id, ok: true, bytes, rowCount, engine }
  Note over W: 失败 → { id, ok: false, error }
```

单文件自包含 ESM，零 import；`init` 仅在真正初始化 WASM 时上报

<!--
worker 端 initWasm 按 URL 字符串归一缓存（URL 对象经结构化克隆每次都是
新对象）；stream 模式不初始化 WASM 直接 exportAsStream；
bytes.buffer 作为 transferable 转移所有权，避免主线程再拷贝。
payload 剥离（函数/AbortSignal/overlay）与超时时钟细节放 Backup。
-->

---

## 降级链

| 失败场景                               | 处理                       | 说明                                                      |
| -------------------------------------- | -------------------------- | --------------------------------------------------------- |
| 用户取消（AbortError）                 | 直接返回 AbortError        | 不进降级链                                                |
| Worker 超时（noFallback）              | 直接失败                   | 主线程重跑同样会冻结，由调用方重试或拆分输入              |
| `terminateWorker`（noFallback）        | 直接失败                   | 主动终止（换配置 / 页面收尾）；不把已终止的工作搬回主线程 |
| Worker 其他失败 · 内部 workbook        | 主线程重跑 Workbook        | 再失败 → Fast stream 兜底 + 降级标记                      |
| Worker 其他失败 · 内部 stream          | 主线程重跑同一 fast stream | 仍失败即终态，不做无意义的第三次构建                      |
| 主线程 main 失败                       | Fast stream 兜底           | 成功时 `error` 携带降级原因，`success` 仍为 `true`        |
| WebAssembly 不可用（需要 WASM 的路径） | 直接 Fast stream           | 不经过 Worker，无 styled 路径可回退                       |

主线程 stream 失败为终态——同一输入确定性复现

<!--
兜底成功：success:true 且 error 携带降级原因
（"Fallback: styles stripped (fast stream). Reason: …"），
degradedFeatures 数组上报实际丢弃特性，供调用方监控降级率。
正常 auto 达到 stream 阈值（≥50k 行或 ≥150 万格）路由到 stream 不算失败兜底：success:true、不带 error。
-->

---
layout: section
---

<div class="kicker"><mdi-shield-check-outline /> Data Model</div>

<h1 v-motion
  :initial="{ y: 28, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, ease: 'easeOut' } }"
>数据建模与一致性</h1>

<p v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, delay: 140, ease: 'easeOut' } }"
>列树 · 格式化 · 损坏防护</p>

---

## flattenColumnTree：一次展开，两条引擎共用

<div class="grid grid-cols-2 gap-10 items-center">

<div>

<p class="font-mono text-sm mb-3">列树：[ 订单(金额, 数量), 客户 ]</p>

<table class="header-demo"><tbody>
  <tr><td colspan="2" class="g">订单</td><td rowspan="2" class="g">客户</td></tr>
  <tr><td>金额</td><td>数量</td></tr>
</tbody></table>

合并：A1:B1（分组 colSpan）、C1:C2（叶子 rowSpan）

</div>

<div class="text-sm">

五个产物，两条引擎共用：

- `leaves` — 金额、数量、客户
- `headerRowCount` = 2
- `headerGrid` — 2×3 表头文本（合并覆盖处为 null）
- `headerCells` — 每格锚点 + span
- `headerMerges` — `<mergeCell>` 列表

</div>

</div>

<style>
.header-demo { border-collapse: collapse; font-size: 0.9em; }
.header-demo td { border: 1px solid rgba(148,163,184,0.18); padding: 6px 22px; text-align: center; background: rgba(255,255,255,0.04); }
.header-demo td.g { background: rgba(129,140,248,0.16); font-weight: 700; color: #a5b4fc; }
</style>

<!--
叶子列 rowSpan = H - depth（向下占满），分组列 colSpan = 叶子数（后序记忆化）。
assertAcyclic 用 visiting/visited 双集合同时拦环与同一列对象复用两次
（菱形复用会静默生成重复数据列）。纯平表头（H=1）不产生 merge，字节与旧版一致。
-->

---

## 格式化链与缺失值口径

<div class="src">src/format-utils.ts</div>

```ts {2-5|8|11-13}
export function resolveCellFormat(col, item) {
  const raw = item == null ? undefined : item[columnProp(col) ?? ""];
  if (!col.format) return raw ?? "";
  if (typeof col.format === "function") return col.format(raw, item);
  return applyFormat(raw, col.format);
}
// ——— applyFormat · enum 分支 ———
if (value == null || isBlankString(value)) return ""; // 缺失值不落 fallback
// Object.hasOwn 而非 spec.map[key]：
// "constructor"/"toString" 沿原型链会绕过 fallback
const key = toStr(value);
const mapped = Object.hasOwn(spec.map, key) ? spec.map[key] : undefined;
return mapped ?? spec.fallback ?? key;
```

<p class="text-xs text-slate-400 mt-2">缺失值（null / undefined / 空串 / 纯空白）永不落 fallback；原型链属性（constructor / toString）不绕过 fallback</p>

<!--
缺失值 = null/undefined/空串/纯空白串，在 enum/date/number/padding 所有
分支渲染空单元格：number 不会把 "" 变 0，padding 不会填出 "00000"，
fallback 只服务"存在但未映射"的值。
-->

---

## 损坏文件防护（判损）

<div class="grid grid-cols-2 gap-4 mt-4 text-sm">

<div class="card" v-click>

**两套 XML 策略**

配置类拒绝（表名 / `font.name` / `numFormat` / pattern / 样式枚举）；数据类清洗（`toStr` 统一 sanitize）

</div>

<div class="card" v-click>

**validateMerges 校验**

扫描线 + 最小堆，重叠检测 O(n²) → O(n log n)

</div>

<div class="card" v-click>

**非有限数字**

NaN / Infinity 转可见字符串，绝不写非法 xsd:double

</div>

<div class="card" v-click>

**硬上限双向拦截**

行 1,048,576（含表头）/ 列 16,384；入口校验 + 构建器自保

</div>

</div>

<!--
配置类字符串被静默清洗会改业务语义 → assertXmlSafeText 报错并给出具体码点
（如 U+0001）；数据文本 sanitizeXmlText 删控制字符、孤立代理项换 U+FFFD。
validateMerges 旧实现 O(n²) 在 4 万条合并约 1s，属用户输入可触发的
算法级 DoS 面；现为排序 + 最小堆 O(n log n)。
-->

---

<div class="kicker"><mdi-speedometer /> Benchmarks</div>

## 性能基准（真实 Chrome，6 列混合类型）

| 规模                      | 路径               | 实测          |
| ------------------------- | ------------------ | ------------- |
| 10,000 行 × 6 列          | auto / Workbook    | ~120ms        |
| 50,000 行 × 6 列          | auto / Fast stream | ~400ms        |
| 100,000 行 × 6 列         | auto / Fast stream | ~780ms        |
| 100,000 行 × 6 列         | Workbook 遗留路径  | 17.5s（悬崖） |
| 100k × 6 克隆 postMessage | Worker 序列化      | ~94ms         |

<p class="text-xs text-slate-400 mt-2">Node Vitest（4 列精简集）SLA：200 / 500 / 1000ms</p>

<!--
toBuffer 约 5.5 万行后超线性 → 路由阈值设在 5 万行。
宽表口径（Node 24.21）见前面"单元格预算"页。
-->

---

## 核心设计取舍

| 取舍               | 选择                          | 代价 / 约束                              |
| ------------------ | ----------------------------- | ---------------------------------------- |
| 样式 vs 吞吐       | 阈值内 WASM，超阈值纯 JS      | 超阈值丢样式，靠 `degradedFeatures` 告知 |
| 主线程 vs Worker   | ≥ 20k 行或 ≥ 25 万格进 Worker | 克隆成本；共享 Worker 串行化             |
| 严格 vs 宽容       | 配置类拒绝、数据类清洗        | 校验分散多模块，需测试守护口径一致       |
| 函数 vs FormatSpec | FormatSpec 可跨 Worker        | 函数格式仅主线程，Worker 路由剥离并告警  |

<!--
ESM-only：与 Vite/现代工具链一致，旧 CJS 消费方不可用；
私有层内联：发布面收敛、.d.ts 自包含，代价是同页双包各持一份引擎。
构建与发布细节见 Backup"工程化底座"页。
-->

---

## 总结：竞争力是工程闭环

<div v-click class="dim-reveal text-xl my-3">

**1 · 分层清晰** — 体验层与核心编排解耦，私有层隔离引擎变更

</div>

<div v-click class="dim-reveal text-xl my-3">

**2 · 多路径互补** — 保真 / 吞吐 / 抗冻结，统一契约串起

</div>

<div v-click class="dim-reveal text-xl my-3">

**3 · 一致性是契约** — 归一、日期、进度、结构化失败，全部有测试守护

</div>

<div v-click class="dim-reveal text-xl my-3">

**4 · 防御式工程** — bundler、跨域 Worker、跨 realm 陷阱都有针对性处理

</div>

---
transition: none
---

## 在线演示

<div class="h-full mt-2 flex flex-col">

<iframe src="https://yourbusiness.github.io/marcusok/zh/play" class="w-full flex-1 min-h-0 rounded border" title="excel-exporter 在线演示"></iframe>

<p class="text-xs text-slate-400 mt-2 mb-0">在线演示：<a href="https://yourbusiness.github.io/marcusok/zh/play" target="_blank" rel="noopener noreferrer">yourbusiness.github.io/marcusok/zh/play</a></p>

</div>

---
layout: end
---

# 谢谢

<p v-motion
  :initial="{ opacity: 0 }"
  :enter="{ opacity: 1, transition: { duration: 600, delay: 200 } }"
  class="text-slate-400 text-xl"
>Q&A</p>

---
layout: section
---

<div class="kicker"><mdi-package-variant-closed /> Backup</div>

<h1 v-motion
  :initial="{ y: 28, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, ease: 'easeOut' } }"
>Backup</h1>

<p v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, delay: 140, ease: 'easeOut' } }"
>常量速查 · 深潜细节 · 工程化底座</p>

---

## 常量速查

| 常量 / 默认值                                 | 值                 |
| --------------------------------------------- | ------------------ |
| `STREAM_ROW_THRESHOLD`                        | 50,000             |
| `STREAM_CELL_THRESHOLD`                       | 1,500,000          |
| `WORKER_ROW_THRESHOLD`                        | 20,000             |
| `WORKER_CELL_THRESHOLD`                       | 250,000            |
| `INDEX_PROP`                                  | `"__index__"`      |
| Excel 最大行 / 列                             | 1,048,576 / 16,384 |
| 流式进度节流                                  | 每 1,000 行        |
| 遮罩 `delayMs` / `minVisibleMs` / `fadeOutMs` | 200 / 300 / 150 ms |
| WASM `timeoutMs` / `maxRetries`               | 10,000ms / 3       |
| Worker `workerTimeoutMs`                      | 120,000ms          |

<style>
.slidev-layout table { font-size: 0.72em; }
.slidev-layout thead th { padding: 5px 10px; }
.slidev-layout tbody td { padding: 4px 10px; }
</style>

---

## 回调隔离 guardCallback

<div class="src">src/index.ts</div>

```ts {8-13}
function guardCallback(cb) {
  if (!cb) return cb;
  const warn = (e) =>
    console.warn("[excel-exporter] user callback threw; ignoring", e);
  return (...args) => {
    try {
      const result = cb(...args);
      // 跨 realm 的 Promise 过不了 instanceof → 按 thenable 判定
      const thenable =
        result !== null &&
        (typeof result === "object" || typeof result === "function") &&
        typeof result.then === "function";
      if (thenable) void result.then(undefined, warn);
    } catch (e) {
      warn(e);
    }
  };
}
```

<p class="text-sm text-slate-300 mt-2 mb-0">组件卸载后的回调抛错 → 仅告警，<strong>不触发整表重建</strong></p>

<!--
类型守卫（object/function）不能省：普通回调返回 undefined，
直接读 result.then 会抛 TypeError 被 catch 吞掉，导致每次正常回调都告警。
隔离必须先于首个 onProgress(0) 接线：否则 onProgress(0) 抛错会裸 reject，
worker 成功后的 onProgress(1) 抛错会落入 catch 触发主线程全量重建。
-->

---

## 序号列：保留字段与展开时机

<div class="src">src/sheet-normalize.ts</div>

```ts {6-7|12-13}
export const INDEX_PROP = "__index__"; // legacy key 别名同保留

export function applyIndexColumn(sheet) {
  if (!sheet.indexColumn) return sheet;
  const opt = sheet.indexColumn === true ? {} : sheet.indexColumn;
  // 用户自带的 __index__ 一律报错：撞名 = 数据被静默顶替
  assertNoReservedIndexProp(flattenColumnTree(sheet.columns).leaves);
  const column = { prop: INDEX_PROP, label: opt.label ?? "序号" };
  return {
    ...sheet,
    columns: [column, ...sheet.columns],
    // merges 数据区相对定位 → 所有列右移一位，用户 merges 同步 +1
    merges: sheet.merges?.map((m) => ({ ...m, col: m.col + 1 })),
  };
}
```

校验后、路由前**只展开一次**——worker / stream 无需各自注入

<!--
width 仅在用户显式给出时写入：此前无条件注入默认宽 6，会让 stream 的
"features not supported (width)" 探测把库默认值当用户配置而必然告警。
默认宽 6 由 Workbook 路径 setColumnWidth 处补。
-->

---

## 合并区写入线性化

<div class="src">src/workbook-builder.ts</div>

```ts {3|8-9}
function addMergeRanges(ws, ranges) {
  // 引擎 addMergeCell 内部 includes 去重是 O(n²)
  const target = ws.data?.worksheet?.mergeCells; // 能力探测私有结构
  if (Array.isArray(target)) {
    const seen = new Set(target);
    for (const range of ranges) {
      if (seen.has(range)) continue;
      target.push(range); // O(n)
      seen.add(range);
    }
    return;
  }
  for (const range of ranges) ws.addMergeCell(range); // 兜底
}
```

4 万条合并：**10s+ → 线性**

<!--
真实源码经 unknown 类型收窄访问私有字段，此处省略类型断言。
引擎按 1.2.0 精确钉版，升级时若内部结构变化只是回退旧性能，不会失效。
4 万条互不重叠合并是校验性能测试的固定场景（< 3000ms 门）。
-->

---

## 超时时钟：只在 postMessage 之后启动

<div class="src">src/worker-exporter.ts</div>

```ts {9-14}
// 先剥离不可克隆字段（函数 / AbortSignal / overlay），再交给结构化克隆
w.postMessage({
  id,
  options: stripFunctionFormats(entry.options),
  wasmUrl: String(getWasmLoader().getOptions().wasmUrl ?? defaultWasmUrl()),
  mode,
});
// 结构化克隆是主线程成本，不算 worker 处理时间；队列等待同样被排除
entry.timer = setTimeout(() => {
  if (active !== entry) return; // 只结算当前请求，排队者不被连坐
  timedOutWorker.terminate();
  rejectEntry(entry, noFallbackError("…timed out (worker terminated)"));
  dispatchNext();
}, entry.timeoutMs); // workerTimeoutMs 默认 120s
```

**noFallback**：主线程重跑同样会冻结——直接失败，由调用方重试或拆分输入

<!--
响应匹配 handleMessage 校验 active.worker === w && active.id === data.id，
被终止旧 Worker 的迟到消息不会错误结算新请求。
构造失败（跨域脚本 SecurityError）标记 workerBroken 防重复尝试。
实际 postMessage 的 options 先经 stripFunctionFormats 剥离。
-->

---

## 取消与派发

| 场景                  | 行为                                          | 说明                                                |
| --------------------- | --------------------------------------------- | --------------------------------------------------- |
| 入队前已 aborted      | 立即 reject                                   | 不注册监听、不进队列                                |
| 排队中 abort          | 移出队列 → reject                             | 不触碰当前 Worker                                   |
| 活动请求 abort / 超时 | terminate 当前 Worker → reject → dispatchNext | 排队请求由新 Worker 继续处理                        |
| 成功 / 失败响应       | resolve / reject → dispatchNext               | 校验 `active.worker === w && active.id === data.id` |
| postMessage 同步抛错  | 只 reject 当前请求，保留健康 Worker           | 如不可克隆 payload 触发 `DataCloneError`            |

单请求在途（FIFO）——共享 Worker 的固有限制，但并发导出互不误伤

<!--
排队中 abort：从队列移除并立即 reject，不触碰当前 Worker；
当前 active abort：terminate 当前 Worker、reject、dispatchNext 用新 Worker
继续排队请求。postMessage 同步抛错（不可克隆 payload）只 reject 当前请求，
保留健康 Worker 给下一个请求。
-->

---

## payload 剥离：不可克隆字段的防线

<div class="src">src/worker-exporter.ts</div>

```ts
const { onProgress, onPhase, overlay, signal, ...rest } = options;
// 函数与 AbortSignal 不可克隆；overlay 已由主线程消费，
// 且可能合法携带 DOM 值（container: HTMLElement）
return {
  ...rest,
  sheets: options.sheets.map((s) => ({
    ...s,
    columns: s.columns.map(stripColumn), // 列上的函数 format 一并移除
  })),
};
```

<p class="text-sm text-slate-300 mt-2">不剥离 → 每次 <code>postMessage</code> 抛 <code>DataCloneError</code> → 静默降级回主线程重建，恰好抵消 Worker 的意义</p>

<!--
真实源码解构时对局部变量做了重命名（_onProgress 等）以通过 lint，
语义与片段一致。stripColumn 递归处理列上的函数 format 并告警，
建议改用可克隆的 FormatSpec。主线程路径（Node / main / 降级重试）仍支持函数格式。
-->

---

## 工程化底座：发布面与构建

<div class="grid grid-cols-2 gap-3 mt-2 text-xs compact-cards">

<div class="card">

**零运行时依赖** — `modern-xlsx` / `fflate` / 私有层构建期内联，无 `dependencies`

</div>

<div class="card">

**私有层不独立发布** — `xlsx-core`（WASM 加载 / 引擎再导出）· `progress-overlay`（遮罩 UI）

</div>

<div class="card">

**ESM-only · `.d.ts` 自包含** — `dts: { resolve: true }` 内联引擎类型，不传导上游 `engines`

</div>

<div class="card">

**Worker 单文件自包含 ESM** — 零 import，由打包器按资产原样发出，不依赖兄弟 chunk

</div>

<div class="card">

**性能基线即产品 SLA** — 本地 200 / 500 / 1000ms；发版 `PERF_SLACK=4` 数量级回归门

</div>

<div class="card">

**集成注意点** — Vite dev 需 `optimizeDeps.exclude`；Worker 脚本必须同源

</div>

</div>

<!--
私有层曾独立发布 npm，3.0 起停发并内联进业务包 dist，发布面收敛；
代价是同页同时使用 excel-exporter 与 excel-preview 时主线程各持一份引擎，
多数页面只用其一、带内容哈希的 WASM 资产通常被 HTTP 缓存去重。
-->
