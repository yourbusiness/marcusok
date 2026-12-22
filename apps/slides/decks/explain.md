# 《@marcusok/excel-exporter 核心逻辑剖析》逐页讲解方案

> 对应讲稿：`apps/slides/decks/excel-exporter.md`
> 规模：39 页 = 主线 30 页 + Backup 9 页
> 建议总时长：约 38 分钟（区间 30–45 分钟）+ Q&A；Backup 不主动讲，按提问跳转。
> 页码约定：下文 `Slide 08` 即 Slidev 播放顺序第 8 页（hash 路由可直接用 `#/8` 跳转）。

---

## 核心概念基础（上台前速览）

> 这一节不是讲稿正文，只为把后面反复出现的几个名词说清楚；台上按需点到即止，不必逐条念。

先用一张关系图串起来：

```text
一份 ExportOptions
  → pickMode 选路
     ├─ Workbook 引擎：modern-xlsx（Rust → WebAssembly）→ 写 OOXML
     ├─ Fast stream 引擎：fast-xlsx（纯 JS）→ 直接写 OOXML + fflate 压缩
     └─ Worker：后台线程执行环境，内部跑上面任一引擎
最终产物：.xlsx = ZIP 包里的 OOXML XML 文件
```

### modern-xlsx（Workbook 引擎）

**一句话版**：Workbook 路径底层用的是第三方开源库 modern-xlsx——用 Rust 写核心、编译成 WebAssembly，负责按 OOXML 规范产出带完整样式的 `.xlsx`。

- **来源**：第三方开源 npm 包（MIT），仓库 `ABCrimson/modern-xlsx`，本仓锁定 `1.2.0`（见 `packages/excel-exporter/THIRD_PARTY_NOTICES.md`），不是本仓自研引擎。
- **接入方式**：私有层 `packages/xlsx-core` 是唯一接入点（WASM 加载 / `configureWasm` / 引擎 API 再导出）；构建时把它的 JS 胶水与 `modern-xlsx.wasm`（约 1.9MB）整体打进 `@marcusok/excel-exporter` 的 `dist`，消费方无需单独安装。
- **主要作用（Slide 11 · Engine 01）**：创建 Workbook / Worksheet、`sheetAddAoa` 批量写数据、完整样式（字体 / 填充 / 边框 / 对齐 / 数字格式）、布局（列宽 / 冻结 / 筛选 / 合并）、`toBuffer()` 序列化；另提供 `dateToSerial`、`encodeCellRef` 等工具。
- **为什么还需要 Fast stream**：`Workbook.toBuffer()` 在约 5.5 万行后出现超线性悬崖（100k×6 约 17.5s），所以大文件走本仓纯 JS 自写的 `fast-xlsx`（无 WASM）；两条路同产 OOXML，只是样式能力与性能取舍不同。

### OOXML（Excel 文件格式）

**一句话版**：`.xlsx` 本质上是一个 ZIP 包，里面按 OOXML 标准放了一组 XML 文件；谁能按规范写出这些 XML，谁就能产出 Excel 能打开的文件。

- **是什么**：Office Open XML（ECMA-376 / ISO/IEC 29500），微软提出的 Office 文档开放标准，`.xlsx` / `.docx` / `.pptx` 都基于它。
- **一个 `.xlsx` 的结构（Slide 16）**：`[Content_Types].xml`、`_rels/.rels`、`xl/workbook.xml`、`xl/_rels/workbook.xml.rels`、`xl/worksheets/sheetN.xml`，以及按需出现的 `xl/sharedStrings.xml`（共享字符串表）与 `xl/styles.xml`（最小数字格式表）；最后由 fflate `zipSync` 压缩成 `.xlsx` 字节。
- **两条引擎的分工**：modern-xlsx 写完整 OOXML（含完整样式）；Fast stream 手写最小合法 OOXML（不写单元格样式，但保留多级表头、合并、数字 / 日期 numFmt）。
- **与「损坏文件防护」的关系（Slide 25）**：Excel 严格校验 OOXML——非法表名 / 越界或重叠的合并 / `<v>NaN</v>` / XML 非法字符 / 超过 1,048,576 行 × 16,384 列，都会让 Excel 弹「需要修复」而导出仍报 `success: true`。所以配置类直接拒绝、数据类统一清洗、非有限数转字符串、硬上限双向校验。

### WebAssembly（WASM）

**一句话版**：WebAssembly 是浏览器和 Node 都能执行的二进制指令格式，Rust / C / C++ 等语言可以编译成 `.wasm` 模块供 JS 调用，速度接近原生；modern-xlsx 的 Rust 核心就是以这种形式运行的。

- **是什么**：一种面向栈式虚拟机的可移植二进制格式（W3C 标准），不是替代 JavaScript，而是给 JS 提供一个高性能、沙箱化的底层计算模块；主流浏览器与 Node 都内置支持。
- **在本项目的用法**：modern-xlsx 的 Rust 核心编译为 `modern-xlsx.wasm`（约 1.9MB），随包 `dist` 分发；浏览器通过 `fetch` + 编译加载，Node 走 `initWasmSync` 同步读盘（`packages/xlsx-core/src/wasm-loader.ts`）；`configureWasm` 可覆盖 `wasmUrl`、`timeoutMs`（默认 10s）、`maxRetries`（默认 3）等。
- **和其他概念的关系**：只有 Workbook 路径依赖 WASM；Fast stream 是纯 JS，完全不用 WASM；出问题时的 `init` 阶段就是它的加载与初始化。
- **失败面（Slide 21）**：浏览器不支持 WebAssembly 或加载失败时，需要 WASM 的路径直接降级到无样式的 Fast stream（无 styled 路径可回退）；Worker 里的 WASM 初始化单独计时，`init` 阶段只在真正初始化时上报一次；主线程加载失败还可能触发主线程重试 / stream 兜底。

### Web Worker（执行环境）

**一句话版**：浏览器的主线程还负责页面渲染和交互，几万行同步导出会把页面卡死；Web Worker 是浏览器的后台线程，可以把导出计算丢过去，主线程继续响应界面。

- **是什么**：浏览器提供的多线程机制；Worker 有独立全局作用域、不能碰 DOM，只能通过 `postMessage` 与主线程通信（结构化克隆有成本；`ArrayBuffer` 可作为 transferable 转移所有权避免拷贝）。
- **在本项目的职责（Slide 19 · Path 03）**：**执行环境而不是第三个引擎**——内部跑 Workbook（modern-xlsx）或 Fast stream（fast-xlsx）。浏览器自动模式下，数据行 ≥ 20,000 或单元格 ≥ 250,000 进 Worker（Slide 08 / 09）；Node / SSR 没有 Web Worker，回退主线程。
- **工程约束（Slide 20 / 21 / 37 / 38）**：单文件自包含 ESM、零 import；函数格式与 `AbortSignal` 不可克隆（Worker 路由剥离函数格式并告警，推荐 FormatSpec）；单 Worker + FIFO 队列；`bytes.buffer` 以 transferable 返回；超时默认 120s，从 `postMessage` 之后计时，超时与 `terminateWorker` 标 `noFallback`；用户取消则终止当前 Worker。
- **克隆成本**：100k × 6 的 `postMessage` 结构化克隆约 94ms（Slide 26）——小数据量进 Worker 不划算，所以有 20k 行 / 25 万格门槛。

---

## 讲者总纲

### 一句话主张

整场只讲一件事：**excel-exporter 把「数据规模 × 样式保真度 × 运行环境」这三个互相打架的变量，收进了一个自动选路的工程闭环**——调用方只写一份声明式配置，三条执行路径（main / worker / stream）产出同一份语义，而且所有取舍都显式上报（`degradedFeatures` / `error` / `noFallback`），不静默改变结果。

### 三条贯穿全场的线

1. **路由线**：规模决定路径（行数 × 单元格双阈值）；`mode` 是在哪跑，`engine` 才是真正产出字节的实现。
2. **契约线**：进度 0 → 1 恰好一次；结果永远 resolve 成结构化 `ExportResult`；跨路径的存储值、日期、缺失值口径一致。
3. **防御线**：每个防御点背后都有一个「看起来成功、实际坏掉」的真实失败面——Excel 判损、`DataCloneError`、空串变 0、孤立代理项、回调抛错。

### 时间分配

| 段落        | 页码  | 建议时长    | 讲法                                    |
| ----------- | ----- | ----------- | --------------------------------------- |
| 开场与全局  | 1–7   | 约 9 分钟   | 先立问题、给全局地图，钉住入口/出口契约 |
| 路由        | 8–10  | 约 5 分钟   | 双阈值代码 → 决策流程图 → 实测依据      |
| Workbook    | 11–14 | 约 5 分钟   | 数据准备流水线、行映射、样式布局        |
| Fast stream | 15–18 | 约 5 分钟   | ZIP 结构、编码、跨阈值一致性            |
| Worker      | 19–21 | 约 4 分钟   | 消息协议、降级链                        |
| 数据建模    | 22–25 | 约 5 分钟   | 列树、格式化、判损防护                  |
| 性能与收尾  | 26–30 | 约 5.5 分钟 | 基准、取舍、总结、演示、Q&A             |

合计约 38 分钟。

**时间紧（目标 30 分钟）时的压缩顺序**：Slide 03 / 09 / 12 / 17 / 20 各压到 30 秒；Slide 25 压到 1 分钟；演示只跑「性能对比」默认场景。以下页面**不要省**：02（问题定义）、05（全局地图）、08（pickMode）、13（值归一）、18（跨阈值一致性）、21（降级链）、24（缺失值口径）、27–28（取舍与总结）。

### 现场操作提示

- **页内点击不要连按**：
  - Slide 08 是 magic-move，共 3 段代码，进入后还要点 2 次才到最后一段，第 3 次点击才离开本页。
  - 代码高亮节奏（第一段进入页面即高亮，页内点击数 = 段数 − 1）：Slide 13 / 24 各 2 次点击；Slide 34 / 35 各 1 次点击；Slide 33（`{8-13}`）与 Slide 36（`{9-14}`）是静态高亮，不占点击；Slide 18 的 `{4-5}` 也是静态高亮，本页只有 3 次 `v-click`。
  - `v-click` 页：Slide 18（3 条要点）、Slide 25（4 张卡片）、Slide 28（4 条总结）。
- **mermaid 图页**（Slide 09 / 12 / 20）：先用一句话说明图的方向或参与者，再顺着箭头指；不要逐字念节点。
- **演示页**（Slide 29）：`transition: none` 是给 iframe 的刻意配置，不是漏配。提前把 play 页面在另一个标签页打开；网络不稳就切本地 `pnpm dev:play`，或直接口播入口后翻页，不在台上排查网络。
- **Backup 区**：讲完主线 30 页再按 Q&A 跳转；文末附「Q&A 页码路由表」。
- **措辞校准**：三条执行路径、两个产出引擎（`modern-xlsx` 与 `fast-xlsx`）；Worker 是执行环境，内部跑 Workbook 或 Fast stream。讲稿已把 Worker 章节标为「Path 03 · Worker（执行环境）」，Slide 07 / 09 也点明 `mode` 与 `engine` 的区别；口播时保持这个口径即可。

---

## 主线（Slide 01 – 30）

### Slide 01 · 封面：@marcusok/excel-exporter

- **建议时长**：30 秒
- **本页目标**：开场定调，30 秒内点出主题与核心技术栈（封面只留标题与日期，技术栈靠口播带过）。
- **讲解顺序**：
  1. 口播定位：「大家好，今天分享的是 `@marcusok/excel-exporter`，一个面向前端管理后台的 Excel 导出引擎，属于内部技术分享。今天不按 API 清单讲，而是按它最核心的三组矛盾展开。」
  2. 口头点到核心技术栈（点到即止，后续章节展开；完整概念见文首「核心概念基础」）：「先看一下核心技术栈——modern-xlsx 是 Rust + WASM 的样式引擎，Fast stream 是纯 JS 手写 OOXML，再加一个 Web Worker 执行环境；细节在后面章节慢慢展开。」
  3. 口播主线：「数据规模、保真度、运行环境——这三者互相拉扯；我要讲的是它们怎么被做成一个工程闭环：一份配置进来，引擎自动选路，最后交出同一份语义。」
  4. 预告：「你会看到三条执行路径，但只需要记一套入口契约和一套一致性规则。」
- **提醒**：封面别超过 30 秒，不在这里讲版本号与目录。
- **过渡**：「先回答第一个问题：为什么已经有那么多 Excel 库，我们还要做它。」

### Slide 02 · 为什么需要它：一屏看懂

- **建议时长**：2 分钟
- **本页目标**：在进源码前，用「三对矛盾 + 一段调用代码」建立问题意识。
- **讲解顺序**：
  1. 指左侧第一、二条，先给结论再给数字：「第一，样式保真 vs 大文件吞吐。带完整样式的 Workbook 路径到 5 万行量级会出现超线性悬崖——真实 Chrome 里 100k 行 × 6 列约 17.5 秒；Fast stream 同样 100k 行约 0.8 秒，代价是丢样式。第二，主线程不能卡死：浏览器自动模式下 ≥ 20k 行或 ≥ 25 万格会自动进 Worker。」
  2. 指第三条：「第三，一致性是契约。跨路径的存储值、日期、进度 0→1、失败结果必须完全一致。不能因为数据跨过阈值，导出结果就悄悄变样。」
  3. **右侧代码（用法示例）逐项指读**——按「入口 → 顶层字段 → sheet 配置 → 列配置 → 返回值」顺序讲（现场 2 分钟版只点入口、列配置、返回值三处；下面拆解供备课与追问备用）：
     - **入口**：`exportExcel(options)` 是统一导出入口，返回 `Promise<ExportResult>`；浏览器里默认挂全屏进度遮罩（`overlay: false` 关闭），任何失败都 resolve 成 `{ success: false, error }`，不会裸 reject。
     - **`filename: "sales-2026"`**：下载文件名；入口校验必须是非空字符串，下载时缺 `.xlsx` 后缀会自动补。
     - **`sheets`**：数组，支持一次导出多个 sheet；这里只给一个 `name: "Sales"`——表名 1–31 字符，不能含 `: \ / ? * [ ]`、不能首尾是撇号，非法表名导出前就结构化报错。
     - **`indexColumn: true`**：引擎内部在数据区前注入一列序号（默认表头「序号」、默认宽 6、从 1 开始）；值由行号生成、不读 `data`，也不改调用方的 `data` / `columns`，用户 `merges` 自动右移一列。传对象可定制 `label` / `width` / `start` / `style` / `headerStyle`（细节见 Slide 34）。
     - **`freezeRows: 1`**：冻结首行表头；只有 Workbook（modern-xlsx）路径生效，走 stream 会丢弃并计入 `degradedFeatures`。
     - **`columns`**：`{ prop: "product", label: "产品" }` 是叶子列——`prop` 对应每行对象的字段名，`label` 是表头文本；没有 `format` 时原样取值（`raw ?? ""`）。
     - **`format: { type: "number", decimals: 2 }`**：声明式 `FormatSpec`（可结构化克隆、能跨 Worker；函数形式只能主线程）。number 分支口径：`null` / `undefined` / 空串 / 纯空白 → 空单元格（不会被 `Number("") === 0` 变成 0）；其余转数字，有限数保留全精度，NaN / Infinity 转可见字符串。`decimals: 2` 只是显示层——Workbook 路径由 `withAutoNumFormat` 推导 numFmt 注入列样式，stream 路径用最小 `styles.xml` 输出同一格式码，存储值仍是全精度（细节见 Slide 18 / 24）。
     - **`style: StylePresets.currency`**：8 个内置预设之一，展开即 `{ numFormat: "#,##0.00", alignment: { horizontal: "right" } }`（千分位两位小数 + 右对齐）；列上显式 `style.numFormat` 优先于 `format` 推导出的 numFmt。
     - **`data: rows`**：`Record<string, unknown>[]`，按各列的 `prop` 取值；调用方无需声明规模，引擎按「行数 × 单元格数」自动选路。
     - **返回值 `result`**：`success` 永远先判；`blob` 是产物，`engine` 是实际产出字节的实现（`modern-xlsx` / `fast-xlsx`），`mode` 是实际走的路径（`main` / `worker` / `stream`）；`degradedFeatures` 只在有特性被 stream 丢弃时出现（这段示例若因规模超阈值走 stream，会列出 `style` 与 `freezeRows`）；另有 `error`（降级成功时也携带降级原因）、`duration`、`rowCount`。
  4. 口播背景：「这是同仓五个业务包之一；仓库里还有 Excel / Word / PDF / PPT 预览，今天只讲 Excel 导出这一个包。」
- **口径提醒（备问）**：示例里 `style: StylePresets.currency` 自带 `numFormat: "#,##0.00"`，Workbook 路径按「显式 `style.numFormat` 优先」显示带千分位的两位数；而 stream 路径的 `columnNumFmt` 只看 `format` 规格（这里 `decimals: 2`、未设 `thousands` → `0.00`，无千分位），且 `style` 整体丢弃。若要让这份配置跨 50k 阈值显示完全一致，把 `thousands: true` 写进 FormatSpec：`{ type: "number", decimals: 2, thousands: true }`。
- **强调句**：「这一页三个词——保真、性能、一致性——后面每一页都在为其中一个服务。样式换吞吐时，我们不静默改变结果，而是用 `degradedFeatures` 显式告诉调用方。」
- **过渡**：「那这份配置背后，引擎暴露了哪些入口？」

### Slide 03 · 入口地图：从业务表到导出结果

- **建议时长**：1.5 分钟
- **本页目标**：让听众知道「我该用哪个入口」，但不逐卡念完。
- **讲解顺序**：
  1. 先分两类：「左边三个是业务入口，右边三个是低层能力与配置。」
  2. 左上 `exportExcel`：「统一入口，主流程是校验 → 注入序号列 → 自动选路（main / worker / stream）→ 触发下载，默认还带进度遮罩。」
  3. 左中 / 左下：「`exportTable` 适配表格数据，兼容 Element Plus 的 `prop`/`label`、Ant Design 的 `dataIndex`/`title` 和旧名 `key`/`header`，支持多级表头；`exportEcharts` 把类目轴、饼图、散点转成表格数据，类目轴支持 wide / long 两种布局（饼图、散点为长表）。两者都是单表输入（顶层直接是 columns/data 或单个 option），包装后走同一个 `exportExcel`。两者都在包装层 try/catch，把适配阶段的错误也转成结构化 `{ success: false, error }`，并透传共有的 `mode` / `download` / `signal` / `overlay`；`exportTable` 另外透传 `dataStyle` / `indexColumn`（`exportEcharts` 没有这两个选项）——这些字段漏传会静默失效。」
  4. 右上低层构建器：「`WorkbookBuilder` 和 `exportAsStream` 给需要批量写多 sheet 或自己控制流程的人。注意它们**不自动展开** `indexColumn`，直连前必须先调 `applyIndexColumn`；前者完整样式，后者高吞吐。」
  5. 右下：「`StylePresets` 有 8 个内置预设；`FormatSpec` 是能跨 Worker 的声明式格式描述（enum / date / datetime / number / padding）。`configureWasm` 是零配置之外的逃生口，常用字段 `wasmUrl`、`workerUrl`、`timeoutMs`、`workerTimeoutMs`。」
- **过渡**：「入口清楚了，今天按什么顺序讲？看下一页路线图。」

### Slide 04 · 今天讲什么

- **建议时长**：30 秒
- **本页目标**：给出路线图和时间预期，让听众知道现在在哪、还剩多久。
- **讲解顺序**：
  1. 「今天按这条主线走：一份配置 → 自动选路 → 三条执行路径、两个产出引擎 → 同一份语义。」（口播补一句：「Worker 是执行环境，底层还是 Workbook / Fast stream 两个引擎之一。」）
  2. 六张卡扫一眼：「先讲入口与契约（回调隔离、进度 0→1、ExportResult），然后是 pickMode 路由的双门槛，再逐个看三条路径：Workbook 保真、Fast stream 吞吐、Worker 抗冻结；最后讲共用的数据建模与一致性契约。」
  3. 指底注主线：「一份配置 → 自动选路 → 三条执行路径（两个产出引擎）→ 同一份语义。」时间安排（30–45 分钟 + Q&A）、收尾与 Backup 放在口播里说明。
- **过渡**：「先看全局流程图，建立一张地图，后面每一页都是其中一块的放大。」

### Slide 05 · 全局流程图

- **建议时长**：2 分钟
- **本页目标**：把端到端流水线一次讲清，作为后续深潜的索引。
- **讲解顺序**：
  1. 第一行从左到右：「`exportExcel` 统一入口，第一步先包一层 `guardCallback` 做回调隔离——为什么必须最先包？简单说就是用户回调抛错不能弄挂导出，细节在 Backup。然后 `validateInput` 校验输入，紧接着展开序号列，再由 `pickMode` 按行数 × 单元格双门槛选路。」
  2. 中间分叉：「三条路：main 主线程 Workbook，保完整样式；worker 后台线程，抗界面冻结；stream 走 Fast stream，纯 JS 高吞吐。下面这行小字别漏：需要 WASM 的路径如果遇到 WASM 不可用，会直接走 stream 兜底，所以路径不是完全互斥的。」
  3. 第二行：「不管走哪条，出口契约一致：`onProgress(1)` 每条路径恰好发一次，然后隔离下载——下载失败只告警，不把已经成功的导出拖进降级链；最后返回 `ExportResult`，带 blob、engine、degradedFeatures。」
- **强调**：「这张图可以当目录：上半部入口和路由，中间三条路径，下半部出口契约。」
- **过渡**：「出口契约里最容易被低估的是进度 0→1，下一页单独用一句话强调。」

### Slide 06 · 每条导出，恰好一次 0 → 1

- **建议时长**：1 分钟
- **本页目标**：把进度契约钉成听众能记住的不变量。
- **讲解顺序**：
  1. 指着大字口播：「每条导出，恰好一次 0 到 1。入口发一次 0；不管成功、失败、取消，还是 WASM 不可用降级到 stream，每条路径在收尾时都恰好发一次 1。」
  2. 「失败和取消也一样收尾：统一 resolve 成结构化 `{ success: false, error }`，永远不会裸 reject。调用方的进度 UI 因此可以只靠 `onProgress(1)` 可靠关闭，不用自己猜失败要不要收。」
  3. 「一个细节：Worker 路径的 `duration` 从调用那一刻起算，包含结构化克隆和往返；这个口径后面基准页还会提。」
- **过渡**：「进度只是出口契约的一半，另一半是 `ExportResult` 和默认遮罩。」

### Slide 07 · 出口契约：ExportResult 与默认遮罩

- **建议时长**：1.5 分钟
- **本页目标**：讲清字段语义（尤其是 `error` 的双语义、`mode` vs `engine`），以及遮罩的默认行为与退出机制。
- **讲解顺序**：
  1. 左表逐行快讲：
     - `success`：「任何失败都 resolve 成 false，永不裸 reject。」
     - `blob` / `engine` / `mode`：「产物与路径；`engine` 才是实际产出字节的实现。」
     - `degradedFeatures`：「stream 丢弃的特性——width、headerStyle、style、dataStyle、freezeRows、autoFilter。」
     - `error`：「失败原因是它；成功但发生了降级时它也携带降级原因，所以调用方必须**先看 success 再读 error**。」
     - `duration` / `rowCount`：「耗时与数据行数；Worker 路径的 duration 包含克隆往返。」
  2. 右侧遮罩：「浏览器默认开启全屏遮罩；`overlay: false` 零开销直通，不挂遮罩不让帧。三个时间参数 `delayMs 200` / `minVisibleMs 300` / `fadeOutMs 150` 收在 Backup 常量速查，需要时口头带一句即可。」
  3. 「它由 `onProgress` / `onPhase` 链式驱动，不是替换你的回调——进度条走 progress，阶段文案走 phase；Workbook 没有中间进度，所以只显示不确定态 spin。Node / SSR 返回空操作句柄，零副作用；遮罩内部异常全部吞掉——增强 UI 不能反过来把导出弄挂。」
- **强调句**：「`ExportResult` 是一个双语义对象，永远先判 `success`；遮罩是默认增强，关掉零成本。」
- **追问预判**：
  - 问「success: true 为什么还有 error？」答：降级成功时用 `error` 携带原因（例如 `Fallback: styles stripped...`），`success` 保持 true，便于程序化监控降级率；是否失败永远以 `success` 为准。
  - 问「下载失败会触发降级吗？」答：不会。Blob 已经在结果里，下载触发失败只 `console.warn`，并照常上报 `download` 阶段。
- **过渡**：「契约定完了，接下来看核心决策：一条导出该走哪条路。」

### Slide 08 · 路由核心：pickMode

- **建议时长**：2.5 分钟
- **本页目标**：讲清双阈值、显式 mode 优先级、Node / 浏览器差异，以及 `workerMode` 字段为什么必须保留。
- **本页操作**：magic-move 共 3 段代码。进入本页后还要点 2 次才到最后一段，第 3 次点击才翻页——不要连点。
- **讲解顺序**：
  1. **第 1 段（常量）**：「先看四个常量。stream 阈值：行数 ≥ 50,000 或单元格 ≥ 1,500,000；worker 阈值：行数 ≥ 20,000 或单元格 ≥ 250,000。全部是大于等于。单元格数怎么算？数据行 × 展开 `indexColumn` 之后的叶子列数，多 sheet 求和；稀疏数据也按满格算，因为构建成本由遍历规模决定。」
  2. **【点击 1】第 2 段（两个布尔）**：「`stream` 和 `needsWorker` 都是‘行数或单元格任一达标’。这里第一次出现双门槛——只看行数会让 4 万行 × 50 列的宽表留在 Workbook 里，下一页给实测。」
  3. **【点击 2】第 3 段（显式 mode 与环境）**：「显式 stream 直接 stream；显式 main 直接 main。没有 Worker 的环境（Node / SSR）里，显式 worker 和 auto 共用同一条回退：达到 stream 阈值走 stream，否则走 main 保样式——不是无条件降级成无样式 stream。浏览器里，显式 worker 或 `needsWorker` 为真就进 worker，再用 stream 阈值决定 worker 里跑 workbook 还是 stream；否则 main。」
  4. 指页脚小字：「这是最短路合并展示；原始实现分显式 / auto 两段，完整实现在 `src/routing.ts`，语义一致。」
- **必须点出的三个坑**：
  1. 「`workerMode` 字段必须保留：`index.ts` 用 `picked.workerMode !== "stream"` 判断是否需要 WASM。丢了它，Node 的 stream 路线会被误判成需要 WASM。」
  2. 「非法 mode 字符串在 `validateInput` 阶段就结构化报错，不会被 `pickMode` 静默当成 auto。」
  3. 「`mode` 是路由选择，`engine` 才是产出字节的实现——下一页再强调一次。」
- **追问预判**：
  - 「为什么 Node 的 auto 达阈值走 stream 而不是 Worker？」Node 没有 Web Worker，只能主线程；达 stream 阈值说明大表，牺牲样式换吞吐。
  - 「为什么显式 worker 在 Node 下不直接失败，而要按阈值回退？」显式 worker 表达的是‘想用并行’；环境不具备时按规模选最合理的本地路径：小表回 main 保样式，大表回 stream。
- **过渡**：「把这段代码翻译成一张决策流程图。」

### Slide 09 · 路由决策流程图

- **建议时长**：1 分钟
- **本页目标**：用图快速复述所有分支，并固定 `mode` / `engine` 的区别。
- **讲解顺序**：从左到右按图走一遍：
  - `main` → 主线程 Workbook。
  - `stream` → 浏览器走 Worker、Node 走主线程，但都是 fast-xlsx。
  - `worker·Node / auto·Node` → 先问达没达 stream 阈值：达到 → stream（主线程）；没到 → main（保样式）。
  - `worker·浏览器` → 直接 worker，内部按之前阈值决定 stream 还是 workbook。
  - `auto·浏览器` → 先看 `needsWorker`：否 → main；是 → worker。
  - 收口：「所以 `mode` 回答‘在哪跑’，`engine` 回答‘谁产出的字节’。浏览器 auto 10 万行：mode 是 worker，engine 是 fast-xlsx；浏览器 auto 1 万行：mode main，engine modern-xlsx；Node auto 10 万行：mode stream，engine fast-xlsx。」
- **口播补充**：「worker 不可用和负载超限是两件事：前者是环境问题，回退到主线程；后者是规模问题，决定在 worker 里用哪条引擎。另外，浏览器里的显式 `mode: "stream"` 也会走 Worker，因此同样受共享 Worker 的 FIFO 与 `workerTimeoutMs` 约束。」
- **过渡**：「阈值为什么定在 2 万 / 25 万、5 万 / 150 万？看实测数据。」

### Slide 10 · 单元格预算的实测依据

- **建议时长**：1.5 分钟
- **本页目标**：用数字说明为什么要看单元格总量，而不仅看行数；为两个单元格阈值提供依据。
- **讲解顺序**：
  1. 读关键行对比：「40k 行 × 50 列 = 200 万格：Workbook 约 6.3 秒、RSS +1.2GB；同样规模 Fast stream 约 1 秒、RSS +58MB。60k × 20 = 120 万格走 stream 约 978ms、+58MB。20k × 100 = 200 万格：Workbook 成本约 3.2 秒 / +258MB，所以 auto 会送 stream；20k × 50 = 100 万格留在 Workbook 约 1.6 秒。」
  2. 归纳：「Workbook 路径的成本由单元格总量决定，不只由行数决定。行数一样、列数不同的两张表，会被行数单指标送进相差一个数量级的路径。150 万格的阈值正好把 200 万格宽表挡在 Workbook 之外，同时给 100 万格（20k × 50，约 1.6 秒）留出余量。」
  3. 口径：「这些是 Node 24.21 的实测；行数阈值 5 万来自 `Workbook.toBuffer` 在约 5.5 万行后的超线性悬崖。」
- **过渡**：「路由定完，进入第一条路径——Workbook。」

### Slide 11 · Engine 01 · Workbook（章节页）

- **建议时长**：20 秒
- **本页目标**：区块转场，点明定位：保真路径。
- **讲解**：「Engine 01，Workbook。底层是 modern-xlsx，Rust + WASM，提供完整样式——这是三条路径里保真度最高的一条，也是 main 和 worker 的 workbook 模式走的那条。它依赖 WASM，所以后面会看到它参与降级链。」
- **过渡**：「先看 `addSheet` 如何准备一条 sheet 的数据。」

### Slide 12 · addSheet：数据准备流水线

- **建议时长**：1 分钟
- **本页目标**：讲清流水线顺序，以及「校验顺序即成本顺序」的设计。
- **讲解顺序**：
  1. 指 mermaid：「从左到右：`flattenColumnTree` 展开列树 → `validateMerges` → `validateSheetLimits` → `validateSheetName` → `withAutoNumFormat` 注入格式 → 行映射 + 值归一 → `sheetAddAoa` 批量写入 → `applyLayout` 处理列宽、样式、冻结、筛选、合并。」
  2. 指代码块：「这里有个小但典型的设计：表名校验前移到数据映射之前。校验本身与数据无关，非法表名不该先白付一次 O(rows × cols) 的行映射才报错——校验顺序按成本排。」
  3. 「这些校验函数与 stream 路径共用同一套，避免出现‘stream zip 成功，但 Excel 打开报损坏’。」
- **过渡**：「流水线里最重的一步是行映射与值归一，展开看。」

### Slide 13 · 行映射与值归一

- **建议时长**：2 分钟
- **本页目标**：讲清序号列特判、数字 / 布尔 / 字符串归一、空串 → null 的原因。
- **本页操作**：代码高亮进入页即显示第一段（序号列）；点 1 次高亮 7–8 行（数字 / 布尔）；点 2 次高亮 9–11 行（字符串）；再点一下翻页。
- **讲解顺序**：
  1. 先看整体：「`rows` 就是 `data.map` 逐行、`columns.map` 逐列。`start` 是序号列起点。」
  2. **【进入即高亮序号列】**：「`columnProp(col) === INDEX_PROP` 时直接返回 `rowIndex + start`——值由行号生成，根本不读 data，零数据复制。这就是为什么序号列不需要改 data 和 columns。」
  3. **【点 1 次，高亮数字 / 布尔】**：「其余列先 `resolveCellFormat` 拿到格式化后的值。数字：有限数原样保留，NaN / Infinity 转可见字符串——它们不是合法的 xsd:double，写 `<v>NaN</v>` 会让 Excel 判损。布尔保持布尔。」
  4. **【点 2 次，高亮字符串分支】**：「字符串先过 `toStr`，统一清洗 XML 非法字符和孤立代理项；如果清洗后是空串，返回 null，写成物理缺失格（不建 `<c>`）。为什么空串要变 null？因为空文本格在 Excel 里 `ISBLANK() = FALSE`，跨过 5 万行走 stream 路径又是直接跳格；同一份数据会因为路由不同让 COUNTA / ISBLANK 公式漂移。所以两条路径都按‘缺失值 = 物理空格’对齐。对象、Date 等兜底分支同样走 `toStr`、空串同样归 null，这里为了篇幅合并展示了。」
  5. 指底部：「写数据用 `sheetAddAoa` 批量写，比逐格 API 快一个数量级。」
- **强调**：「归一化的目标不是好看，而是两条路径逐格一致。」
- **追问预判**：
  - 「为什么 Number 要判 isFinite？」非法 xsd:double 会产出 Excel 判损文件。
  - 「为什么 toStr 在字符串上也要跑？」enum / padding / 函数 format 的返回值可能带非法 XML 字符或孤立代理项，必须两条路径写一样。
- **过渡**：「数据写进去后，样式和布局怎么落到每个格子上？看 `applyLayout`。」

### Slide 14 · applyLayout：样式合并语义 + 索引缓存

- **建议时长**：1.5 分钟
- **本页目标**：讲清表头 / 数据两套合并语义的区别、索引缓存的动因，以及几个容易踩的引擎细节。
- **讲解顺序**：
  1. 指左侧链（注意口径）：「表头与数据是两套语义。表头：`BaseCellStyle` 铺底，然后取列的 `headerStyle`，没有就取表级 `headerStyle`——**用户这两个层级之间是整体替换**，不做字段合并；但 `BaseCellStyle` 仍以字段级合并兜底，所以两者都没声明对齐时默认居中。数据：`BaseCellStyle` → `dataStyle` → 列 `style`，逐层字段级深合并，`numFormat` 后者覆盖前者。」
  2. 指右侧代码：「`cachedStyleIndex` 解决引擎的一个行为：modern-xlsx 的 `StyleBuilder.build` 每次调用都会追加新的 font / fill / xf 记录，不去重。100 个同样样式的表头就会生成 100 条重复记录。所以这里用 `JSON.stringify(style)` 做 key 缓存，结构相同的样式共享一个 `styleIndex`；miss 了再调 `buildStyleIndex`。」
  3. 补三个实现细节（时间紧可略）：「稀疏行视觉补齐：带 fill / border 的列在缺失值处会创建无 `<v>` 的格子，让边框视觉连续，同时 `ISBLANK` 语义不变；`BaseCellStyle` 是冻结的，防止调用方就地修改污染后续导出；遍历数据格时按 `cell.reference` 反解列号，而不是按位置索引，因为引擎对跳过的空格做稠密打包，按位置会错列。」
- **强调**：「表头侧列 `headerStyle` 与表 `headerStyle` 是二选一（整体替换），数据侧 `dataStyle` → 列 `style` 是字段级深合并——这个不对称是刻意设计，避免表级字段意外混进表头；两者都以 `BaseCellStyle` 字段级兜底。」
- **过渡**：「Workbook 保真但重；当规模超过阈值，或者需要兜底时，第二条路径 Fast stream 登场。」

### Slide 15 · Engine 02 · Fast stream（章节页）

- **建议时长**：20 秒
- **本页目标**：转场，定位「吞吐路径 / 无 WASM」。
- **讲解**：「Engine 02，Fast stream——纯 JS 手写 OOXML，用 fflate 压缩，不走 WASM，专门避开 `Workbook.toBuffer` 在 5.5 万行后的悬崖。它换来的是速度和内存；样式基本放弃，但列宽、冻结这类布局特性会通过 `degradedFeatures` 上报（正常 stream 路由与失败兜底都会上报）。」
- **过渡**：「先拆开它产出的 ZIP 里有什么。」

### Slide 16 · ZIP 产物分解

- **建议时长**：1.5 分钟
- **本页目标**：说明 Fast stream 不是「简化版黑盒」，而是一个最小合法 OOXML 包；理解按需产出文件与内存 / 吞吐取舍。
- **讲解顺序**：
  1. 自上而下指树：「xlsx 本质是 ZIP。这里固定写 `[Content_Types].xml` 和 `_rels/.rels`；`xl/workbook.xml` 写 sheet 名和 rId，配套 `workbook.xml.rels`；每个 sheet 一个 `xl/worksheets/sheetN.xml`，包含表头行、数据行和 mergeCells。`sharedStrings.xml` 只有出现字符串时才写；`styles.xml` 只有存在日期 / 数字格式时才写——无格式需求时完全不输出 styles.xml，纯文本导出产物和旧版一致。」
  2. 「压缩用 `zipSync` level 1：低压缩率换吞吐。100k 行 × 6 列大约 0.8 秒。」
  3. 指底部：「同步整表组装 XML：用内存换吞吐；不依赖 WASM，也是 WASM 不可用时的兜底路径。」
- **过渡**：「包结构清楚了，里面的单元格和样式如何编码？」

### Slide 17 · 单元格编码与样式注册表

- **建议时长**：1.5 分钟
- **本页目标**：讲清单元格编码、跳格与样式注册表的去重；理解 stream 如何保留数字 / 日期格式。
- **讲解顺序**：
  1. 左侧编码：「数字写 `<c r t="n"><v>…</v></c>`；布尔写 `t="b"`，值 1 / 0；字符串进共享字符串表，写 `t="s"` 和索引；默认样式索引 0 省略 `s` 属性，产物更紧凑。空串直接跳过——缺失 `<c>` 就是物理空单元格，和 Workbook 路径的 null 跳格对齐。」
  2. 「每 1000 行检查一次 `AbortSignal` 并回报中间进度。注意末批次如果总行数正好是 1000 的整数倍，会跳过那个 1，把 1 留给统一的 terminal `onProgress(1)`。补充一句：`AbortSignal` 只在主线程 stream 路径传入；Worker 里的 stream 不带 signal，取消靠 terminate。」
  3. 右侧样式注册表：「`xfFor(numFmt)` 先查已有 xf；没有就在 `numFmtIds` 里分配 numFmt id，自定义编号从 164 起，全局去重；每个不同 numFmt 只建一个 cellXf。`xml()` 在没有任何 numFmt 时直接返回 null，不输出 styles.xml；有的话，**可变内容只有 `numFmts` + `cellXfs`**，字体 / 填充 / 边框输出固定默认项以满足 schema。共享字符串的 `<t xml:space="preserve">` 保留空白。」
- **过渡**：「这也解释了下一个问题：跨过 5 万行阈值，值和显示格式会不会变？」

### Slide 18 · 跨阈值：存储值与格式语义不漂移

- **建议时长**：1.5 分钟
- **本页目标**：讲清 `withAutoNumFormat` 与「存储值 + numFmt」的解耦，以及哪些仍然会丢。
- **本页操作**：`{4-5}` 为静态高亮（0 次点击）；3 条 `v-click` 要点，页内共 3 次点击。
- **讲解顺序**：
  1. 代码：「`withAutoNumFormat` 针对 date / datetime / number 三类 FormatSpec，用 `numFormatForSpec` 推出 Excel 格式码；如果列 style 没显式设 `numFormat`，就注入到列级 style。显式 `numFormat` 恒优先。」
  2. **【静态高亮：if 注入那两行】**：「注入后，Workbook 路径把数字 / 日期存成真正的数值（日期是序列号），显示交给 numFmt。」
  3. **【点击 1】**：「第一条：两条路径都存全精度值，显示格式走同一套 numFmt 语义。number 的 decimals / thousands 只是显示层；stream 端最小 styles.xml 输出同样的格式码，所以不会出现一侧舍入一侧全精度、一侧有千分位一侧没有。」
  4. **【点击 2】**：「第二条：日期按 UTC 分量转 Excel 序列号，时区无关。注意 date-only ISO 字符串按 ECMA-262 解析为 UTC 午夜；本地构造的 Date 在非 UTC 时区可能落到前一天，推荐 ISO 或 `Date.UTC`。」
  5. **【点击 3】**：「第三条要诚实：样式和布局仍会在 stream 路径丢弃——border、fill、freezeRows 这些不漂移不了，它们就是没有；所以用 `degradedFeatures` 显式上报，而不是假装没丢。」
- **强调**：「跨阈值不漂移的是**存储值 + numFmt**；样式能力本身是另一回事。这是‘保真 / 吞吐’取舍里的边界。」
- **过渡**：「第三条路径：把工作搬出主线程的 Worker。」

### Slide 19 · Path 03 · Worker（执行环境）（章节页）

- **建议时长**：20 秒
- **本页目标**：转场，定位 Worker 的职责是抗冻结，不改变算法。
- **讲解**：「Path 03，Worker。核心目标是主线程不卡：浏览器里 ≥ 2 万行或 ≥ 25 万格自动进 Worker。它跑的还是 Workbook 或 Fast stream，只是换到后台线程——所以严格说 Worker 是执行形态，不是第三种产出引擎。实现上有一个关键约束：单文件自包含、零 import。」
- **过渡**：「先看主线程和 worker 之间怎么通信。」

### Slide 20 · 消息协议

- **建议时长**：1.5 分钟
- **本页目标**：讲清请求 / 响应、init / build / progress 消息，以及单文件与 transferable 两个实现点。
- **讲解顺序**：
  1. 时序图从上往下：「主线程 `exportInWorker` 发 `{ id, options, wasmUrl, mode }`；worker 只有在需要 WASM 时初始化；初始化后回报 `phase: "init"` 的耗时；流式路径每 1000 行回报 progress；构建结束回报 `phase: "build"` 的耗时；最后 `ok: true` 带 bytes、rowCount、engine。失败则是 `ok: false` + error。」
  2. 三个细节：「一，`export.worker.js` 是单文件自包含 ESM、零 import——浏览器 module worker 解析不了裸说明符，所以构建期把依赖全部内联。二，`init` 只在真正初始化 WASM 时上报；已缓存或 stream 模式不报。worker 端按 URL 字符串归一缓存，因为 URL 对象经过结构化克隆每次都是新对象。stream 模式直接 `exportAsStream`，不碰 WASM。三，`bytes.buffer` 作为 transferable 转移所有权，避免主线程再拷贝一次。payload 剥离和超时时钟细节放 Backup。」
- **过渡**：「Worker 也可能失败，失败后怎么办？降级链。」

### Slide 21 · 降级链

- **建议时长**：2 分钟
- **本页目标**：完整讲清六种场景的处理策略和设计理由，这是全场防御式工程的重点页。
- **讲解顺序**（按行读表，每行补 why）：
  1. 「用户取消（AbortError）：直接返回 AbortError，不进降级链——取消是调用方意图，不应该再花时间兜底。」
  2. 「Worker 超时（带 `noFallback`）：直接失败，不重试、不降级。因为主线程重跑同样的大负载大概率同样卡死，或者 worker 已经挂死；让调用方重试或拆分输入更合理。」
  3. 「`terminateWorker`（同样带 `noFallback`）：直接失败，不重试、不降级。它是主动终止（换 `wasmUrl`/`workerUrl` 或页面收尾），重跑主线程既违背终止意图，又把要规避的冻结补回来；调用方重试会用新配置重建 worker，排队请求同样失败。」
  4. 「Worker 其他失败、内部跑的是 workbook：先主线程重跑 Workbook 保样式；再失败才 Fast stream 兜底并打降级标记。」
  5. 「Worker 其他失败、内部跑的是 stream：主线程重跑同一个 fast stream；同一输入确定性复现，再失败就是终态，不做无意义的第三次构建。」
  6. 「主线程 main 失败：Fast stream 兜底；成功时 `success` 仍为 true，但 `error` 携带降级原因。」
  7. 「WebAssembly 不可用且路径需要 WASM：直接 Fast stream，不经过 Worker——没有 styled 路径可回退。」
  8. 底部：「主线程 stream 失败是终态，原因同上：同一输入确定性复现。」
- **强调**：「兜底成功不是‘看起来成功’：`success: true` 但 `error` 写明 `Fallback: styles stripped (fast stream). Reason: ...`，同时 `degradedFeatures` 列出实际丢弃的特性，供调用方监控降级率。反过来，正常 auto 达到 stream 阈值路由到 stream 不算失败兜底：`success: true`、不带 `error`。」
- **追问预判**：
  - 「为什么超时不算降级？」见上：`noFallback`；主线程重跑会重新造成冻结。
  - 「`terminateWorker` 为什么也直接失败？」它是主动终止（换配置 / 页面收尾），不能把工作悄悄搬回主线程继续跑。
  - 「为什么 stream 失败不再兜底 stream？」确定性复现，第三次必然失败，只白付成本。
  - 「WASM 不支持为什么不先进 Worker？」Worker 里同样需要 WASM，没有 styled 路径可走。
- **过渡**：「三条路径讲完，接下来是它们共同遵守的——数据建模与一致性。」

### Slide 22 · Data Model · 数据建模与一致性（章节页）

- **建议时长**：20 秒
- **本页目标**：转场，强调三条路径共享同一套建模规则。
- **讲解**：「前面三条路径各自解决不同约束，但它们必须共享同一套数据建模规则：列树、格式化、损坏防护。这一部分回答的是‘为什么跨路径语义能一致’：不是靠几份实现碰巧一样，而是靠共用同一套展开和归一逻辑，再加上测试守护。」
- **过渡**：「先看列树展开。」

### Slide 23 · flattenColumnTree：一次展开，两条引擎共用

- **建议时长**：1.5 分钟
- **本页目标**：讲清多级表头的展开规则和五个产物，以及防环 / 防菱形复用的设计。
- **讲解顺序**：
  1. 指左图：「列树 `[订单(金额, 数量), 客户]` 展开后是两行表头：订单是分组列，横跨金额和数量两列，合并 A1:B1；客户是叶子列，垂直占满两行，合并 C1:C2。规则：叶子列 `rowSpan = H - depth`（向下占满剩余表头），分组列 `colSpan = 子树叶子数`（后序记忆化算一次）。」
  2. 指右侧：「五个产物两条引擎共用（Worker 复用同一套构建器）：`leaves` 是真正产生数据的列（金额、数量、客户）；`headerRowCount = 2`；`headerGrid` 是 2 × 3 的表头文本矩阵（被合并覆盖的格为 null）；`headerCells` 记录每个表头格的锚点和 span，供样式使用；`headerMerges` 只有 span > 1 的表头格，平表头 H = 1 不产生 merge，字节与旧版一致。」
  3. 「一个细节：`assertAcyclic` 用 visiting / visited 双集合，同时拦真正的环和‘同一个列对象挂在两个父节点下’的菱形复用——后者 DFS 会把它走两次，静默生成重复数据列，比起报错更难排查。」
- **过渡**：「列树决定写在哪个格子；格式化链决定这个格子写什么值。」

### Slide 24 · 格式化链与缺失值口径

- **建议时长**：1.5 分钟
- **本页目标**：讲清 `resolveCellFormat` 分发、enum 缺失值守卫、原型链防护，以及全类型统一的缺失值口径。
- **本页操作**：代码高亮进入页即显示第一段（2–5 行）；点 1 次高亮第 8 行；点 2 次高亮 11–13 行；再点一下翻页。
- **讲解顺序**：
  1. 整体：「`resolveCellFormat` 是统一入口：从行对象按 prop 取值，没有 format 就返回 `raw ?? ""`；函数形态直接调 `col.format(raw, item)`；对象形态走 `applyFormat`。」
  2. **【进入即高亮 2–5 行】**：「函数形态仅主线程路径支持；跨 Worker 必须用 FormatSpec，因为函数不可结构化克隆。item 为 null 时按全字段缺失处理，避免属性访问抛裸 TypeError。」
  3. **【点 1 次，高亮 enum 第一行】**：「到了 enum 分支，第一件事是缺失值守卫：null、undefined、空串、纯空白串直接返回空串，不查 map，也不落 fallback。fallback 只服务‘存在但未映射’的值。否则数据空洞会被填成‘未知’这类有业务含义的假值。」
  4. **【点 2 次，高亮 hasOwn 那几行】**：「查表用 `Object.hasOwn`，不用 `spec.map[key]`。朴素下标访问会沿原型链找到 `constructor`、`toString`、`__proto__` 这些属性，它们非 nullish，会绕过 fallback，把函数源码写进单元格。key 先经过 `toStr`。」
  5. 底部总结：「这个缺失口径在 enum / date / number / padding 所有分支一致：number 不会把 `""` 变 0，padding 不会补出 `"00000"` 假编号，date 不会写成空白文本格。」
- **追问**：「为什么纯空白串也算缺失？」数据库 / 表单 / CSV 最常见缺失形态就是空或空白；`Number(" ") === 0` 会在财务数据里造出一个有意义的 0。
- **过渡**：「数据值处理对了，还要保证写出的包不会被 Excel 判损。」

### Slide 25 · 损坏文件防护（判损）

- **建议时长**：1.5 分钟
- **本页目标**：讲清「两种字符串策略、合并校验复杂度、非有限数、硬上限」四层防护，以及共同目标：消灭「success: true 但 Excel 判损」。
- **本页操作**：4 张 `v-click` 卡片，每点一次讲一张。
- **讲解顺序**：
  1. **【点 1】**「两套 XML 策略：配置类字符串——表名、`font.name`、`numFormat`、date / datetime 的 pattern，以及样式枚举 ——直接拒绝，因为静默清洗会改变业务语义（比如改了表名）；报错会给出具体码点，如 U+0001。数据类文本——单元格和表头——用 `toStr` 统一清洗：删非法控制字符，孤立代理项替换成 U+FFFD，两条路径写出的内容一致。」
  2. **【点 2】**「`validateMerges`：形状 / 边界校验之后，重叠检测用排序 + 扫描线 + 最小堆，从 O(n²) 降到 O(n log n)（实现上是排序 + 最小堆管理到期 + 活动集合；典型不重叠输入下活动集合很小，发现首个重叠即立即抛错）。旧实现 4 万条不重叠合并在校验上就要约 1 秒；合并范围来自用户输入时，这本身就是算法级 DoS 面。」
  3. **【点 3】**「非有限数字：NaN、Infinity 转成可见字符串，绝不写非法 xsd:double。」
  4. **【点 4】**「硬上限双向拦截：行 1,048,576（包含表头行）、列 16,384。入口 `validateInput` 校验一次，构建器里再自保一次——因为低层构建器可能被直接调用，绕过入口校验。」
- **强调**：「这些防护的共同靶子是同一类故障：导出返回 `success: true`，用户打开文件却弹修复。这类‘静默坏文件’比报错更伤信任。」
- **过渡**：「正确性讲完，看性能实测。」

### Slide 26 · 性能基准（真实 Chrome，6 列混合类型）

- **建议时长**：1.5 分钟
- **本页目标**：给出可感知的性能画像，并说明基准口径与 CI 门禁。
- **讲解顺序**：
  1. 读表：「真实 Chrome、6 列混合类型：1 万行走 Workbook 约 120ms；5 万行 auto 走 Fast stream 约 400ms；10 万行约 780ms。同样 10 万行如果留在 Workbook 遗留路径是 17.5 秒——这就是悬崖。另外 10 万 × 6 的 `postMessage` 结构化克隆约 94ms，这是 Worker 序列化的主线程成本。」
  2. 「为什么 stream 阈值是 5 万行？因为 `toBuffer` 在约 5.5 万行后开始超线性，阈值设在 5 万留一点安全边界。宽表口径（Node 24.21）就是前面‘单元格预算’那页。」
  3. 指底部小字：「Node Vitest 用的是 4 列精简集，SLA 是 200 / 500 / 1000ms。」CI 设 `RUN_PERF=0` 跳过性能测试、发版流水线用 `PERF_SLACK=4` 放宽成数量级回归门——这些机制口播即可，不在幻灯片上展开；本地机器负载高时也可能偶发抖动，但稳定失败就是真实回归。
- **过渡**：「每个数字背后都是一次取舍，下一页集中列出。」

### Slide 27 · 核心设计取舍

- **建议时长**：1 分钟
- **本页目标**：把整套设计归纳成四行取舍，让听众带走「为什么不是一个大一统路径」。
- **讲解顺序**：
  1. 「样式 vs 吞吐：阈值内用 WASM 保样式，超阈值用纯 JS 保吞吐；代价是超阈值丢样式，所以用 `degradedFeatures` 告知调用方。」
  2. 「主线程 vs Worker：浏览器里 ≥ 2 万行或 ≥ 25 万格进 Worker；代价是结构化克隆成本，以及共享 Worker 串行化——并发导出要排队。」
  3. 「严格 vs 宽容：配置类拒绝、数据类清洗；代价是校验分散在多个模块，需要测试守护口径一致。」
  4. 「函数 vs FormatSpec：FormatSpec 可跨 Worker；函数格式仅主线程支持，Worker 路由会剥离并告警。」
  5. 补页脚备注：「另外两个工程取舍——ESM-only 和私有层内联——放到了 Backup 的‘工程化底座’页，发布面与构建细节在那。」
- **过渡**：「最后用四句话收束。」

### Slide 28 · 总结：竞争力是工程闭环

- **建议时长**：1 分钟
- **本页操作**：4 个 `v-click`，逐条点出。
- **讲解顺序**：
  1. **【点 1】**「分层清晰：体验层与核心编排解耦，私有层隔离引擎变更——换引擎、改 WASM 加载不影响业务 API。」
  2. **【点 2】**「多路径互补：保真、吞吐、抗冻结，各自解决一个约束，但被统一契约串起来。」
  3. **【点 3】**「一致性是契约：归一、日期、进度、结构化失败，全部有测试守护——不是靠约定，而是靠测试。」
  4. **【点 4】**「防御式工程：bundler、跨域 Worker、跨 realm 陷阱都有针对性处理——例如 Vite 预打包、同源 Worker、跨 iframe 的 Date / Promise 判定。」
  5. 收尾口播：「所以这套东西的竞争力不是某一个引擎最快，而是把规模、保真、环境三者的取舍，收进一个每条路径都遵守同一份语义、且每个降级都显式告知的工程闭环里。」
- **过渡**：「讲得再多不如现场看一眼，下面是在线演示。」

### Slide 29 · 在线演示

- **建议时长**：1.5 分钟
- **本页目标**：直观展示两条演示线——性能对比与样式系统；同时准备离线兜底。
- **讲解 / 操作**：
  1. 页内是 GitHub Pages 的 play iframe，需联网；提前打开好，本地 `pnpm dev:play` 作为兜底。
  2. 推荐演示顺序（时间紧只做第 1 步）：
     - 打开「excel-exporter — 性能对比」demo：用默认或选一个数据量，对比 auto / main / worker / stream 的耗时、文件体积、阶段拆解——对应前面路由与基准页。
     - 时间允许再看「样式系统」demo：StylePresets 预设与组合配方，一键导出真实文件验证样式。
  3. 若 iframe 加载慢或网络不通，直接口播「页面上有在线演示入口，本地也可以 `pnpm dev:play`」然后翻页，不在台上排查网络。
- **提醒**：本页设置了 `transition: none`，是给 iframe 用的，切换时不闪；不要以为漏了转场配置。
- **过渡**：「今天就到这里，谢谢大家，进入 Q&A。」

### Slide 30 · 谢谢 / Q&A

- **建议时长**：30 秒 + Q&A
- **本页目标**：收尾，把 Q&A 引到 Backup 区。
- **讲解**：「谢谢大家。有问题现在可以提，我最后备份了几页深潜细节，问到哪块我直接跳过去讲。」
- **Q&A 操作**：善用文末「Q&A 页码路由表」；不要在主线上反复翻回，必要时用 Slidev overview（`o`）或直接输页码跳 Backup。冷场时可主动抛一个：「比如大家可能会好奇：为什么超时之后不重试主线程？——原则在降级链那页，Backup 里还有超时时钟和取消派发的细节。」

---

## Backup（Slide 31 – 39）

> 使用原则：**不主动按顺序讲**；仅在 Q&A 命中对应问题时跳转。每页给出 30–90 秒的讲法。

### Slide 31 · Backup（章节页）

- **建议时长**：20 秒
- **本页目标**：告诉听众 Backup 的导航方式。
- **讲解**：「Backup 区三层：第一页是常量速查，方便核对数字；中间几页是主线里只提了一句的实现细节；最后是发布与构建。问到哪块我直接跳过去。」

### Slide 32 · 常量速查

- **建议时长**：30 秒（或只在被问时展示）
- **本页目标**：被问到阈值或默认值时直接停在这里，让听众也能看到数字。
- **讲解顺序**：
  1. 指前四行：「stream 和 worker 的四个阈值——行数 / 单元格双门槛。」指 `INDEX_PROP`：「序号列保留字 `__index__`。」指 Excel 上限：「1,048,576 行 / 16,384 列。」指流式进度：「每 1,000 行节流一次。」指遮罩：「delayMs 200 / minVisibleMs 300 / fadeOutMs 150。」指 WASM / Worker：「WASM 加载 timeoutMs 10,000、maxRetries 3；Worker 超时 120,000ms，可用 `configureWasm` 覆盖。」
  2. 强调：「这些默认值分别对齐 `routing.ts`、`xlsx-core` 的 loader 和 `progress-overlay`，不是文档里的孤立数字。」

### Slide 33 · 回调隔离 guardCallback

- **建议时长**：1 分钟
- **本页目标**：讲清为什么回调需要隔离，以及跨 realm 的 thenable 判定。
- **讲解顺序**：
  1. 「用户回调（onProgress / onPhase）是调用方代码，常见抛错场景是组件卸载后回调还在触发。如果不隔离，有两个很隐蔽的后果：一是入口的 `onProgress(0)` 抛错会变成裸 reject，破坏‘永远 resolve 结构化结果’的契约；二是更隐蔽的——worker 已成功拿到 Blob 后，收尾 `onProgress(1)` 抛错会落进 catch，把整份工作簿在主线程全量重建，甚至降级剥样式。」
  2. 指高亮的 thenable 判定段（代码块高亮 `{8-13}` 覆盖完整的 thenable 判定与 rejection 接走）：「异步回调也会漏：TS 允许把 async 函数赋给返回 void 的回调，它的 rejection 同步 catch 捕不到。所以按 thenable 判断——不能写 `instanceof Promise`，iframe 等跨 realm 的 Promise 过不了 `instanceof`。类型守卫也不能省：普通回调返回 undefined，直接读 `result.then` 会抛 TypeError 被 catch 吞掉，结果每次正常回调都告警。异步 rejection 用 `result.then(undefined, warn)` 接走。」
  3. 「隔离必须在首个 `onProgress(0)` 接线之前包好，顺序不能反。」
- **过渡**：「如果问题问到序号列……」

### Slide 34 · 序号列：保留字段与展开时机

- **建议时长**：1 分钟
- **本页目标**：讲清保留字段冲突、展开时机与 merges 平移，以及 width 默认值的细节。
- **讲解顺序**：
  1. 「`INDEX_PROP` 是 `__index__`，legacy 的 `key` 别名同样保留。用户自带的 `__index__` 列在入口一律报错——构建器对它的特判是无条件的，值由行号生成、永不读 data；如果放行，不是报错而是数据被静默顶替，`success` 还是 true。」
  2. **【进入即高亮 6–7 行（冲突检查）】**：「`applyIndexColumn` 先判断有没有启用（第 4 行，不在高亮范围内），再查冲突。」
  3. **【点 1 次，高亮 12–13 行】**：「展开就是 prepend 一个列对象，并把用户 merges 的 col 全部加 1——merges 是相对数据区定位的，插一列后必须同步右移，否则指向错位。」
  4. 「展开时机是校验之后、路由之前，只展开一次；worker 和 stream 拿到的 sheets 已经含虚拟列，不需要各自注入。低层构建器不自动展开，直连时要自己调 `applyIndexColumn`。」
  5. 补设计细节：「序号列的 width 只在用户显式给出时写入。之前无条件注入默认宽度 6，stream 的特性探测会把库默认值当成用户配置，每次带 `indexColumn` 的 stream 导出必然告警 width 被丢弃；默认宽 6 改由 Workbook 路径在 `setColumnWidth` 处补。」
- **过渡**：「合并区写入也是性能坑，下一页。」

### Slide 35 · 合并区写入线性化

- **建议时长**：1 分钟
- **本页目标**：讲清引擎 O(n²) 去重问题与能力探测 + 回退的稳妥改法。
- **讲解顺序**：
  1. 「引擎的 `addMergeCell` 内部用 `mergeCells.includes(range)` 去重，逐条调用是 O(n²)；4 万条互不重叠合并光这个循环就要 10 秒以上。」
  2. **【进入即高亮第 3 行（能力探测）】**：「所以这里能力探测引擎私有结构 `ws.data.worksheet.mergeCells`；如果拿到数组，就用 Set 去重后一次性 push，变成 O(n)。」
  3. **【点 1 次，高亮 8–9 行】**：「push 和 `seen.add` 在循环里完成，保持‘重复项忽略’语义。」
  4. 「如果引擎内部结构变了，`Array.isArray` 探测失败就回退逐条 `addMergeCell`——引擎按 1.2.0 精确钉版，升级最多退回旧性能，不会失效。配套的 `refCol` 只解析单元格引用的前导字母，服务样式热路径。」
- **过渡**：「超时怎么计时也有讲究。」

### Slide 36 · 超时时钟：只在 postMessage 之后启动

- **建议时长**：1 分钟
- **本页目标**：讲清超时计时起点、单请求结算与 `noFallback` 的错误语义。
- **本页操作**：代码块静态高亮 `{9-14}` 的 `setTimeout` 计时段（0 次点击）；先讲上面的 `postMessage`，再指着静态高亮的计时段讲计时起点、单请求结算与 `noFallback`。
- **讲解顺序**：
  1. 「先剥离不可克隆字段再 `postMessage`；结构化克隆是主线程成本，不算 worker 处理时间；排队等待也被排除。所以超时定时器是在 `postMessage` 之后才启动的，默认 `workerTimeoutMs` 是 120 秒。」
  2. 「超时回调里先检查 `active !== entry` 直接返回——只结算当前请求，排队请求不被连坐；然后 terminate 当前 worker、以 `noFallbackError` 拒绝、`dispatchNext` 用新 worker 继续处理排队项。」
  3. 「`noFallback` 的含义：超时意味着 worker 挂死或负载本身超出预算，主线程重跑同样会冻结，所以直接失败，由调用方重试或拆分输入。」
  4. 补充：「响应匹配在 `handleMessage` 里校验 `active.worker === w && active.id === data.id`，被终止旧 worker 的迟到消息不会错误结算新请求；构造失败（跨域 `workerUrl` 抛 SecurityError）会标记 `workerBroken`，避免每次导出重复构造；实际 `postMessage` 的 options 先经 `stripFunctionFormats`。」
- **过渡**：「取消与队列派发的完整规则，下一页用一张表收束。」

### Slide 37 · 取消与派发

- **建议时长**：1 分钟
- **本页目标**：用决策表收束取消、超时、响应与同步抛错的处理。
- **讲解顺序**（逐行）：
  1. 「入队前已 aborted：立即 reject，不注册监听、不进队列。」
  2. 「排队中 abort：从队列移除并 reject，不触碰当前 Worker。」
  3. 「活动请求 abort / 超时：terminate 当前 Worker → reject → `dispatchNext`，排队请求由新 Worker 继续。」
  4. 「成功 / 失败响应：resolve 或 reject 后 `dispatchNext`；响应必须匹配 `active.worker === w && active.id === data.id`。」
  5. 「`postMessage` 同步抛错：只 reject 当前请求，保留健康 Worker——比如不可克隆 payload 触发 `DataCloneError`。」
  6. 底部：「单请求在途的 FIFO 是共享 Worker 的固有限制，但好处是并发导出不会互相误伤：一个长任务不再让排队的小请求一起超时。」
- **过渡**：「为什么会触发不可克隆？看 payload 剥离。」

### Slide 38 · payload 剥离：不可克隆字段的防线

- **建议时长**：1 分钟
- **本页目标**：讲清哪些字段不能/不必跨线程，以及不剥离的后果。
- **讲解顺序**：
  1. 「发往 Worker 前先解构掉 `onProgress`、`onPhase`、`overlay`、`signal`：函数和 `AbortSignal` 不可结构化克隆；overlay 已经在主线程消费完，而且它可能合法携带 DOM 值，比如 `container: HTMLElement`。然后把每个 sheet 的 columns 递归过 `stripColumn`，列上的函数 format 一并移除。」
  2. 强调底部：「不剥离的后果是每次 `postMessage` 抛 `DataCloneError` → 被降级逻辑接住 → 回到主线程重建，恰好把 Worker 存在的意义抵消掉。这也是为什么函数 format 在 Worker 路由要剥离并告警，建议改用可克隆的 FormatSpec。」
  3. 「真实源码里解构变量做了重命名以通过 lint，语义和片段一致。主线程路径（Node / main / 降级重试）仍然支持函数格式。」
- **过渡**：「最后看一下发布面与构建。」

### Slide 39 · 工程化底座：发布面与构建

- **建议时长**：1 分钟
- **本页目标**：收束工程化与发布面，回答「为什么零依赖、为什么单文件 Worker、为什么私有层内联」。
- **讲解顺序**（六张卡分三组）：
  1. 「依赖与发布：零运行时依赖，`modern-xlsx`、`fflate`、私有层都在构建期内联；私有层 `xlsx-core`（WASM 加载与引擎再导出）和 `progress-overlay`（遮罩 UI）不单独发布；ESM-only，`.d.ts` 自包含（`dts.resolve` 内联引擎类型，上游 `engines` 不影响消费方安装）。」
  2. 「产物与门禁：Worker 是单文件自包含 ESM、零 import，由打包器按资产原样发出，不依赖兄弟 chunk；性能基线即产品 SLA——本地 200 / 500 / 1000ms，发版 `PERF_SLACK=4` 作为数量级回归门。」
  3. 「集成注意点：Vite dev 需 `optimizeDeps.exclude`；Worker 脚本必须同源，只有 WASM 二进制允许跨域。」
  4. 补取舍：「私有层 3.0 起停发 npm 并内联，发布面收敛；代价是同页同时用 excel-exporter 和 excel-preview 时，主线程各持一份引擎——多数页面只用其一，而且带内容哈希的 WASM 资产通常被 HTTP 缓存去重。」
- **收口**：Backup 结束，回到 Q&A。

---

## 附：Q&A 页码路由表

| 可能的问题                                           | 跳转页        | 一句话回答                                                                                 |
| ---------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------ |
| 进度为什么只保证 0 和 1？失败会停在中间吗？          | Slide 06 / 07 | 每条路径恰好一次 0 → 1，失败与取消也会在结构化返回前收尾发 1                               |
| `success: true` 为什么还带 `error`？                 | Slide 07      | 降级成功时用 `error` 携带降级原因，先判 `success`                                          |
| 路由阈值是多少？为什么看单元格？                     | Slide 08 / 10 | 50k 行 / 150 万格走 stream；20k 行 / 25 万格进 Worker；宽表成本由格数决定                  |
| `mode` 和 `engine` 有什么区别？                      | Slide 09 / 07 | `mode` 是在哪跑，`engine` 是产出字节的实现（modern-xlsx / fast-xlsx）                      |
| Worker 超时 / `terminateWorker` 为什么不重试主线程？ | Slide 21 / 36 | `noFallback`：超时重跑同样会冻结；`terminateWorker` 是主动终止，直接失败让调用方重试或拆分 |
| 为什么 stream 失败不再兜底一次？                     | Slide 21      | 同一输入确定性复现，第三次构建无意义                                                       |
| 跨阈值数字会不会被舍入 / 千分位丢失？                | Slide 17 / 18 | 全精度存储 + 同 numFmt 语义，stream 用最小 styles.xml                                      |
| 空值为什么是空白而不是 0 或 fallback？               | Slide 24      | 缺失值口径在 enum / date / number / padding 全分支统一为空单元格                           |
| Excel 打开提示修复是怎么防的？                       | Slide 25      | 配置类拒绝 + 数据类清洗 + 合并/上限校验 + 非有限数处理                                     |
| 用户回调里抛错会怎样？                               | Slide 33      | `guardCallback` 隔离，只告警，不影响导出与结构化结果                                       |
| `indexColumn` 怎么展开？为什么不能用 `__index__`？   | Slide 34      | 校验后、路由前只展开一次；保留字撞名会静默顶替数据，入口直接报错                           |
| 4 万条合并为什么不卡？                               | Slide 25 / 35 | 写入线性化到 O(n)，重叠校验 O(n log n)                                                     |
| 并发导出会互相影响吗？取消呢？                       | Slide 36 / 37 | 单请求在途 FIFO；abort / timeout 只结算当前请求，排队请求交新 Worker                       |
| 为什么函数 format 在 Worker 里不生效？               | Slide 27 / 38 | 函数不可结构化克隆，Worker 路由剥离并告警，改用 FormatSpec                                 |
| 为什么零依赖、为什么私有层不单独发布？               | Slide 39      | 构建期内联、发布面收敛，代价是同页双包各持一份引擎                                         |

---

## 附：讲台待办清单（上场前 5 分钟）

1. 确认投影分辨率下重点页不溢出：Slide 02、07、21、25、27、39（内容最密）；Slide 09、20 的 mermaid 缩放为 0.62，确认后排可读。
2. 提前打开 play 页面（Slide 29 的 iframe 依赖联网），并准备本地 `pnpm dev:play` 兜底。
3. 记住页内点击节奏：Slide 08 magic-move 2 次；Slide 13 / 24 各 2 次；Slide 34 / 35 各 1 次；Slide 18 三次 `v-click`；Slide 25 / 28 各 4 次 `v-click`；Slide 33 / 36 静态高亮 0 次。
4. 回看 Backup 九页，确认 Q&A 页码路由表能直接跳转（hash 路由 `#/页码`）。
5. 口播前缀提醒：Worker 是执行形态（第 3 章），产出引擎只有 modern-xlsx 与 fast-xlsx 两个——和 Slide 07 / 09 的口径保持一致。
