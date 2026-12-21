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

<h3 v-motion
  :initial="{ y: 20, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 640, delay: 160, ease: 'easeOut' } }"
>数据规模 × 保真度 × 运行环境</h3>

<p v-motion
  :initial="{ opacity: 0 }"
  :enter="{ opacity: 1, transition: { duration: 640, delay: 320 } }"
  class="text-slate-400"
>前端基础设施 · 内部技术分享 · 2026-12</p>

<!--
开场 30 秒定位：一个面向前端管理后台的 Excel 导出引擎。
核心主张：数据规模 × 保真度 × 运行环境三者的工程闭环，
路线由行数×单元格数自动决定，语义在所有路径间保持一致。
-->

---

## 今天讲什么

<div class="grid grid-cols-3 gap-4 mt-6">

<div class="card" v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 400, delay: 0, ease: 'easeOut' } }">

<div class="text-indigo-400 text-2xl"><mdi-rocket-launch-outline /></div>

**入口与契约**

回调隔离 · 进度 0→1

</div>

<div class="card" v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 400, delay: 90, ease: 'easeOut' } }">

<div class="text-violet-400 text-2xl"><mdi-arrow-decision-outline /></div>

**路由 pickMode**

双阈值决策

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

**Worker 引擎**

后台线程抗冻结

</div>

<div class="card" v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 400, delay: 450, ease: 'easeOut' } }">

<div class="text-cyan-400 text-2xl"><mdi-shield-check-outline /></div>

**失败与建模**

降级链 · 列树 · 格式化

</div>

</div>

<!--
所有代码片段均摘自 packages/excel-exporter/src 真实源码（有删节）。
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
<div class="pnode">pickMode<small>双阈值路由</small></div>

</div>

<div class="pfan" v-motion
  :initial="{ opacity: 0, y: 16 }"
  :enter="{ opacity: 1, y: 0, transition: { duration: 480, delay: 200, ease: 'easeOut' } }">

<div class="pcard"><div class="pmode">main</div><div class="pdesc">主线程 Workbook<br>完整样式</div></div>
<div class="pcard"><div class="pmode">worker</div><div class="pdesc">后台线程<br>抗冻结</div></div>
<div class="pcard"><div class="pmode">stream</div><div class="pdesc">Fast stream<br>高吞吐</div></div>

</div>

<div class="text-center text-xs text-slate-400 -mt-1">WASM 不可用 → 直接走 stream 兜底</div>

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

## 回调隔离 guardCallback

<div class="src">src/index.ts</div>

```ts {9-11}
function guardCallback(cb) {
  if (!cb) return cb;
  const warn = (e) => console.warn("[excel-exporter] callback threw", e);
  return (...args) => {
    try {
      const result = cb(...args);
      // async 回调的第二形态：rejected promise 逃不过同步 catch
      // 按 thenable 判断：iframe 等跨 realm 的 Promise 通不过 instanceof
      if (result !== null && typeof result.then === "function") {
        void result.then(undefined, warn);
      }
    } catch (e) {
      warn(e);
    }
  };
}
```

组件卸载后的回调抛错 → 仅告警，**不触发整表重建**

<!--
按 thenable 判断而非 instanceof Promise：iframe / node:vm 等跨 realm
的 Promise 通不过 instanceof。隔离必须先于首个 onProgress(0) 接线。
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
// auto + Node/SSR：无 Worker 全局 → stream 或 main（保样式，不降级无样式流）
if (!browser) return stream ? { mode: "stream" } : { mode: "main" };
if (!needsWorker) return { mode: "main" };
return { mode: "worker", workerMode: stream ? "stream" : "workbook" };
```
````

<!--
显式 mode 语义：stream（浏览器进 worker）/ main（强制主线程）/
worker（Node 下回退 main 保样式，而不是降级无样式 stream）。
非法 mode 字符串在 validateInput 结构化报错。
-->

---

## 路由决策流程图

```mermaid {theme: 'base', themeVariables: { primaryColor: '#182338', primaryTextColor: '#e2e8f0', primaryBorderColor: '#6366f1', lineColor: '#64748b', fontSize: '14px' }, scale: 0.72}
flowchart LR
  A["pickMode"] --> B{"显式 mode?"}
  B -- "stream / main" --> C["按声明执行"]
  B -- "worker" --> D{"browser?"}
  D -- "Node/SSR" --> E["回退 main 保样式"]
  D -- "浏览器" --> F["worker + stream? stream : workbook"]
  B -- "auto" --> G{"browser?"}
  G -- "Node/SSR" --> H{"达 stream 阈值?"}
  H -- "是" --> I["stream"]
  H -- "否" --> E
  G -- "浏览器" --> J{"needsWorker?"}
  J -- "否" --> K["main"]
  J -- "是" --> F
```

`mode` 是路由选择，`engine` 才是实际产出字节的实现

<!--
显式 worker + Node：保留样式走 main 对应路径（workbook），而不是直接降级
无样式 stream——"worker 不可用"与"负载超限"是两件事。
-->

---

<div class="kicker"><mdi-speedometer /> 单元格预算的实测依据</div>

| 规模                       | 路径        | 实测（Node 24.21） |
| -------------------------- | ----------- | ------------------ |
| 40k 行 × 50 列（200 万格） | Workbook    | ~6.3s、RSS +1.2 GB |
| 同规模                     | Fast stream | ~1s、RSS +100 MB   |
| 60k 行 × 20 列（120 万格） | stream      | ~978ms、+58 MB     |
| 20k × 100（200 万格）      | Workbook    | ~3.2s / +258 MB    |

150 万格挡住 200 万格宽表，给 100 万格留余量

<!--
Workbook 路径成本由单元格总量决定：行数相同、列数不同的两张表，
会被行数单指标送进相差一个数量级的路径。20k×50（100 万格）约 1.6s，
仍在带样式路径的余量内。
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

```mermaid {theme: 'base', themeVariables: { primaryColor: '#182338', primaryTextColor: '#e2e8f0', primaryBorderColor: '#22d3ee', lineColor: '#64748b', fontSize: '14px' }, scale: 0.8}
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

```ts {4|6-7|9-12}
const rows = config.data.map((item, rowIndex) =>
  columns.map((col) => {
    // 序号列：值由行号生成、不读 data，零数据复制
    if (columnProp(col) === INDEX_PROP) return rowIndex + start;
    const v = resolveCellFormat(col, item);
    if (typeof v === "number") return Number.isFinite(v) ? v : toStr(v);
    if (typeof v === "boolean") return v;
    // 空串 = 缺失值 → null：物理缺失格（不建 <c>），与 stream 跳格对齐
    if (typeof v === "string") {
      const s = toStr(v);
      return s === "" ? null : s;
    }
    const fallback = toStr(v);
    return fallback === "" ? null : fallback;
  }),
);
sheetAddAoa(ws, [...headerGrid, ...rows], { origin: "A1" }); // 批量写入
```

<!--
归一细节：非有限数字（NaN/Infinity 非法 xsd:double）转可见字符串；
字符串同样过 toStr 清洗 XML 非法字符/孤立代理项——两条路径内容逐格一致。
空文本格 ISBLANK()=FALSE，跨 50k 阈值会让 COUNTA 类公式漂移。
-->

---

## applyLayout：两种合并语义 + 索引缓存

<div class="grid grid-cols-2 gap-8">

<div class="chain">

表头<br>
<b>BaseCellStyle</b> <span class="arrow">→</span> 列 headerStyle ?? 表 headerStyle<br>
<span class="text-xs text-slate-400">整体替换</span><br><br>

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

## 合并区写入线性化

<div class="src">src/workbook-builder.ts</div>

```ts {3,8-10}
function addMergeRanges(ws, ranges) {
  // 引擎 addMergeCell 内部 includes 去重是 O(n²)
  const target = ws.data?.worksheet?.mergeCells; // 能力探测私有结构
  if (Array.isArray(target)) {
    const seen = new Set(target);
    for (const range of ranges) {
      if (seen.has(range)) continue;
      target.push(range);
      seen.add(range);
    }
    return; // O(n)
  }
  for (const range of ranges) ws.addMergeCell(range); // 兜底
}
```

4 万条合并：**10s+ → 线性**；配套 `refCol` 只解析前导字母服务热路径

<!--
引擎按 1.2.0 精确钉版，升级时若内部结构变化只是回退旧性能，不会失效。
4 万条互不重叠合并是校验性能测试的固定场景（< 3000ms 门）。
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
>纯 JS OOXML + fflate · 无 WASM</p>

---

## ZIP 产物分解

```text
xlsx (zipSync level 1 — 低压缩换吞吐)
├─ [Content_Types].xml        总是
├─ _rels/.rels                总是
├─ xl/workbook.xml            总是（sheet 名称与 rId）
├─ xl/_rels/workbook.xml.rels
├─ xl/worksheets/sheetN.xml   表头行 + 数据行 + mergeCells
├─ xl/sharedStrings.xml       有字符串时
└─ xl/styles.xml              有日期/数字格式时（最小样式表）
```

10 万行 × 6 列 ≈ **0.8s**；无格式需求时完全不输出 styles.xml

<!--
同步、整表在内存组装 XML：牺牲理论最优内存换极低常数开销。
仍是 WASM 不可用时的兜底路径（WebAssembly 不支持 → finishWithStream）。
-->

---

## 单元格编码与样式注册表

<div class="grid grid-cols-2 gap-8 text-sm">

<div>

<div class="src">src/fast-xlsx.ts · 单元格编码</div>

```ts
out.push(`<c r="${ref}"${s} t="n">…</c>`); // 数字
out.push(`<c r="${ref}"${s} t="b">…</c>`); // 布尔 1/0
out.push(`<c r="${ref}"${s} t="s">…</c>`); // 共享字符串
// 空串直接跳过：缺失 <c> = 物理空单元格
```

每 1000 行检查 AbortSignal 并回报中间进度

</div>

<div>

<div class="src">src/fast-xlsx.ts · 样式注册表</div>

```ts
xfFor(numFmt) {
  // 自定义 numFmt id 从 164 起，全局去重
  let id = numFmtIds.get(numFmt);
  if (id === undefined)
    numFmtIds.set(numFmt, id = 164 + numFmtIds.size);
  // 每个 numFmt 一个 cellXf
}
xml() { return numFmtIds.size ? /* numFmts+cellXfs */ : null; }
```

</div>

</div>

<!--
共享字符串 xml:space="preserve" 保留空白；默认样式索引 0 省略 s 属性保持紧凑。
styles.xml 只含 numFmts + cellXfs，字体/填充/边框全默认。
-->

---

## 跨阈值：格式语义不漂移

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

</v-clicks>

<!--
number 规格存全精度：decimals/thousands 只是 numFmt 显示层。
stream 端最小 styles.xml 输出同样格式码 → 跨 5 万行不出现
"一侧舍入一侧全精度"或"一侧有千分位一侧没有"。
-->

---
layout: section
---

<div class="kicker"><mdi-worker /> Engine 03</div>

<h1 v-motion
  :initial="{ y: 28, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, ease: 'easeOut' } }"
>Worker</h1>

<p v-motion
  :initial="{ y: 16, opacity: 0 }"
  :enter="{ y: 0, opacity: 1, transition: { duration: 560, delay: 140, ease: 'easeOut' } }"
>后台线程 · 单文件自包含 · 零 import</p>

---

## 消息协议

```mermaid {theme: 'base', themeVariables: { primaryColor: '#182338', primaryTextColor: '#e2e8f0', primaryBorderColor: '#22d3ee', lineColor: '#64748b', fontSize: '14px', actorBkg: '#182338', actorBorder: '#6366f1', actorTextColor: '#e2e8f0' }, scale: 0.7}
sequenceDiagram
  participant M as 主线程 exportInWorker
  participant W as export.worker.js
  M->>W: { id, options, wasmUrl, mode }
  W->>W: mode≠stream 且未就绪 → initWasm
  W-->>M: { id, phase: "init", duration }
  W-->>M: { id, progress }（每 1000 行）
  W-->>M: { id, phase: "build", duration }
  W-->>M: { id, ok: true, bytes, engine }（transferable）
  Note over W: 失败 → { id, ok: false, error }
```

单文件自包含 ESM——浏览器模块 Worker 解析不了裸说明符

<!--
worker 端 initWasm 按 URL 字符串归一缓存（URL 对象经结构化克隆每次都是
新对象）；stream 模式不初始化 WASM 直接 exportAsStream；
bytes.buffer 作为 transferable 转移所有权，避免主线程再拷贝。
-->

---

## payload 剥离：不可克隆字段的防线

<div class="src">src/worker-exporter.ts</div>

```ts
const { onProgress, onPhase, overlay, signal, ...rest } = options;
// 函数与 AbortSignal 不可结构化克隆；overlay 已由主线程消费，
// 且可能合法携带 DOM 值（container: HTMLElement）
return {
  ...rest,
  sheets: options.sheets.map((s) => ({
    ...s,
    columns: s.columns.map(stripColumn), // 列上的函数 format 一并移除
  })),
};

// 不剥离 → 每次 postMessage 抛 DataCloneError
// → 静默降级回主线程重建，恰好抵消 Worker 的意义
```

<!--
stripColumn 递归处理列上的函数 format 并告警，建议改用可克隆的 FormatSpec。
主线程路径（Node / main / 降级重试）仍支持函数格式。
-->

---

## 超时时钟：只在 postMessage 之后启动

<div class="src">src/worker-exporter.ts</div>

```ts {6-9}
w.postMessage({ id, options, wasmUrl, mode });
// 结构化克隆是主线程成本，不算 worker 处理时间；
// 队列等待时间同样被排除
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
-->

---

## 取消与派发

```mermaid {theme: 'base', themeVariables: { primaryColor: '#182338', primaryTextColor: '#e2e8f0', primaryBorderColor: '#6366f1', lineColor: '#64748b', fontSize: '14px' }, scale: 0.72}
flowchart LR
  A["enqueue"] --> B{"已 aborted?"}
  B -- "是" --> C["立即 reject"]
  B -- "否" --> D["监听 abort + 入队"]
  D --> E["dispatchNext"]
  E --> F{"active 空闲?"}
  F -- "是" --> G["队首 → Worker → postMessage"]
  G --> H{"abort / 超时"}
  H -- "是" --> I["terminate → reject → 继续"]
  H -- "否" --> J["等待结果"]
```

单请求在途（FIFO）——共享 Worker 的固有限制，但并发导出互不误伤

<!--
排队中 abort：从队列移除并立即 reject；当前 active abort：terminate
当前 Worker、reject、dispatchNext 用新 Worker 继续排队请求。
-->

---

## 降级链

```mermaid {theme: 'base', themeVariables: { primaryColor: '#182338', primaryTextColor: '#e2e8f0', primaryBorderColor: '#a78bfa', lineColor: '#64748b', fontSize: '14px' }, scale: 0.8}
flowchart LR
  A["浏览器 worker 失败"] --> B{"原因?"}
  B -- "取消" --> C["AbortError · 不进降级链"]
  B -- "超时 / terminate" --> D["noFallback · 直接失败"]
  B -- "其他" --> E{"worker 内是?"}
  E -- "workbook" --> F["主线程重跑（保样式）"]
  E -- "stream" --> G["同一实现 · 终态"]
  F --> H{"仍失败?"}
  H -- "是" --> I["Fast stream 兜底 + 降级标记"]
```

主线程 main 失败 → 同样走 Fast stream 兜底

<!--
兜底成功：success:true 且 error 携带降级原因
（"Fallback: styles stripped (fast stream). Reason: …"），
degradedFeatures 数组上报实际丢弃特性，供调用方监控降级率。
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
>列树 · 序号列 · 格式化链</p>

---

## flattenColumnTree：一次展开，三路共用

<div class="grid grid-cols-2 gap-10 items-center">

<div>

```html
列树: [ 订单(金额, 数量), 客户 ]
```

<table class="header-demo"><tbody>
  <tr><td colspan="2" class="g">订单</td><td rowspan="2" class="g">客户</td></tr>
  <tr><td>金额</td><td>数量</td></tr>
</tbody></table>

合并：A1:B1（分组 colSpan）、C1:C2（叶子 rowSpan）

</div>

<div class="text-sm">

五个产物，三路共用：

- `leaves` — 金额、数量、客户
- `headerRowCount` = 2
- `headerGrid` — 2×3 文本矩阵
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

## 序号列：保留字段与展开时机

<div class="src">src/sheet-normalize.ts</div>

```ts {7-8}
export const INDEX_PROP = "__index__"; // legacy key 别名同保留

export function applyIndexColumn(sheet) {
  if (!sheet.indexColumn) return sheet;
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

## 格式化链与缺失值口径

<div class="src">src/format-utils.ts</div>

```ts {2-6|8-11}
export function resolveCellFormat(col, item) {
  const raw = item == null ? undefined : item[columnProp(col) ?? ""];
  if (!col.format) return raw ?? "";
  if (typeof col.format === "function") return col.format(raw, item);
  return applyFormat(raw, col.format);
}

// applyFormat enum 分支（各分支同一判空口径）：
if (value == null || isBlankString(value)) return ""; // 缺失值不落 fallback
// Object.hasOwn 而非 spec.map[key]："constructor"/"toString"
// 沿原型链会绕过 fallback，写出 "function Object()…"
const mapped = Object.hasOwn(spec.map, key) ? spec.map[key] : undefined;
```

<!--
缺失值 = null/undefined/空串/纯空白串，在 enum/date/number/padding 所有
分支渲染空单元格：number 不会把 "" 变 0，padding 不会填出 "00000"，
fallback 只服务"存在但未映射"的值。
-->

---

## 判损防护

<v-clicks>

- **两套 XML 策略** — 配置类拒绝（表名/font.name/numFormat），数据类清洗
- **validateMerges** — 扫描线 + 最小堆，O(n²) → 线性
- **非有限数字** — NaN/Infinity 转可见字符串，不写非法 xsd:double
- **硬上限** — 行 1,048,576 / 列 16,384，入口与构建器双向拦截

</v-clicks>

<!--
配置类字符串被静默清洗会改业务语义 → assertXmlSafeText 报错并给出具体码点
（如 U+0001）；数据文本 sanitizeXmlText 删控制字符、孤立代理项换 U+FFFD。
validateMerges 旧实现 O(n²) 在 4 万条合并约 1s，属用户输入可触发的
算法级 DoS 面。
-->

---

<div class="kicker"><mdi-speedometer /> Benchmarks</div>

## 性能基准（真实 Chrome / Node 24.21）

| 规模                      | 路径               | 实测          |
| ------------------------- | ------------------ | ------------- |
| 10,000 行 × 6 列          | auto / Workbook    | ~120ms        |
| 50,000 行 × 6 列          | auto / Fast stream | ~400ms        |
| 100,000 行 × 6 列         | auto / Fast stream | ~780ms        |
| 100,000 行 × 6 列         | Workbook 遗留路径  | 17.5s（悬崖） |
| 100k × 6 克隆 postMessage | Worker 序列化      | ~94ms         |

<!--
性能基线本地阈值即产品 SLA（SLACK=1）：CI / pre-push 设 RUN_PERF=0 跳过，
发版流水线 PERF_SLACK=4 作数量级回归门。
toBuffer 约 5.5 万行后超线性 → 路由阈值设在 5 万行。
-->

---

## 核心设计取舍

| 取舍               | 选择                          | 代价                         |
| ------------------ | ----------------------------- | ---------------------------- |
| 样式 vs 吞吐       | 阈值内 WASM，超阈值纯 JS      | `degradedFeatures` 显式暴露  |
| 主线程 vs Worker   | ≥ 20k 行或 ≥ 25 万格进 Worker | 克隆成本；共享 Worker 串行化 |
| 严格 vs 宽容       | 配置类拒绝、数据类清洗        | 消灭"success 但损坏"         |
| 函数 vs FormatSpec | FormatSpec 可跨 Worker        | 函数格式仅主线程             |

<!--
ESM-only：与 Vite/现代工具链一致，旧 CJS 消费方不可用；
私有层内联：发布面收敛、.d.ts 自包含，代价是同页双包各持一份引擎。
-->

---

## 总结：竞争力是工程闭环

<div v-click class="dim-reveal text-xl my-3">

**1 · 分层清晰** — 体验层与核心编排解耦，私有层隔离引擎变更

</div>

<div v-click class="dim-reveal text-xl my-3">

**2 · 多引擎互补** — 保真 / 吞吐 / 抗冻结，统一契约串起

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

<div class="h-100 mt-2">

<iframe src="https://yourbusiness.github.io/marcusok/zh/play" class="w-full h-full rounded border" title="excel-exporter 在线演示"></iframe>

</div>

文档站：<https://yourbusiness.github.io/marcusok/zh/play>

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
>常量速查 · 追问备用</p>

---

## 常量速查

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

<style>
.slidev-layout table { font-size: 0.72em; }
.slidev-layout thead th { padding: 5px 10px; }
.slidev-layout tbody td { padding: 4px 10px; }
</style>

---
layout: end
---

# 谢谢

<p v-motion
  :initial="{ opacity: 0 }"
  :enter="{ opacity: 1, transition: { duration: 600, delay: 200 } }"
  class="text-slate-400 text-xl"
>Q&A</p>
