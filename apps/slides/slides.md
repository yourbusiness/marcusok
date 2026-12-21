---
theme: default
title: excel-exporter 技术分享
info: |
  @marcusok/excel-exporter v3.4.7 —— 数据规模 × 保真度 × 运行环境的导出引擎工程闭环。
routerMode: hash
transition: slide-left
drawings:
  persist: false
layout: cover
class: text-center
---

# @marcusok/excel-exporter

### 数据规模 × 保真度 × 运行环境的导出引擎工程闭环

前端基础设施 · 内部技术分享 · 2026-12

---

# 今天讲什么

<div class="grid grid-cols-2 gap-10 text-left mt-6">

<div>

- 仓库全景：5 个发布包 + 2 个私有层
- 三条执行路径与自动路由
- 三大写出引擎的取舍
- 降级链与失败语义

</div>

<div>

- 校验、安全与判损防护
- 性能工程与关键数字
- 演进脉络与设计取舍
- 在线演示

</div>

</div>

---

## 仓库全景：能力矩阵

| 类别   | 包                         | 版本   | 定位                                                             |
| ------ | -------------------------- | ------ | ---------------------------------------------------------------- |
| 导出   | `@marcusok/excel-exporter` | 3.4.7  | Excel 导出引擎：声明式 API、自动路由、完整样式、Worker、快速流式 |
| 预览   | `@marcusok/excel-preview`  | 2.4.10 | xlsx 只读预览：Worker 解析、虚拟滚动                             |
| 预览   | `word / pdf / ppt-preview` | 0.1.x  | docx / PDF / pptx 只读预览                                       |
| 私有层 | `xlsx-core`                | 1.0.1  | modern-xlsx 集成层：WASM 加载、资产分发                          |
| 私有层 | `progress-overlay`         | 1.0.0  | 通用进度遮罩：状态机 + 纯 DOM                                    |

<v-click>

**工程底座**：pnpm 9 + Turborepo · tsup（全仓 ESM-only）· Vitest · Changesets · VitePress 双语文档站

</v-click>

---

## 包边界：构建期自包含

```text
消费方
  └─ @marcusok/excel-exporter（发布包零 runtime dependencies）
       ├─ tsup noExternal 内联：xlsx-core + progress-overlay
       ├─ 构建期打包：modern-xlsx@1.2.0（Rust + WASM）、fflate
       └─ WASM / Worker 随 exports 映射分发（带内容哈希资产）
```

<v-click>

**为什么私有化**：私有层曾独立发布 npm，跨包版本耦合、升级协调成本高；
收敛后发布面只剩面向业务的包，内部层级可自由重构。

</v-click>

<v-click>

**已知取舍**：同页同时用 exporter 与 preview 时，主线程各持一份引擎与 WASM
（多数页面只用其一，WASM 资产通常被 HTTP 缓存去重）。

</v-click>

---
layout: section
---

# 总体架构

三条执行路径 · 一致的对外契约

---

## 三条执行路径

```text
                ┌─────────────────────────────┐
                │      exportExcel(options)    │
                │  overlay 包装 + 回调隔离      │
                └──────────────┬──────────────┘
                               ▼
                ┌─────────────────────────────┐
                │       exportExcelCore        │
                │ 校验 → 序号列 → pickMode     │
                └──────────────┬──────────────┘
          ┌────────────────────┼────────────────────┐
          ▼                    ▼                    ▼
   main 主线程           worker 后台线程        fast stream 主线程
   WorkbookBuilder       export.worker.js       exportFastXlsx
   (modern-xlsx)         ├─ Workbook 构建       (纯 JS + fflate)
   完整样式              └─ Fast stream         无样式 / 高吞吐
```

---

## 路由决策：行数 × 单元格数双阈值

```text
STREAM_ROW_THRESHOLD  = 50_000      STREAM_CELL_THRESHOLD = 1_500_000
WORKER_ROW_THRESHOLD  = 20_000      WORKER_CELL_THRESHOLD = 250_000
```

| 规模                    | 浏览器（auto）          | Node / SSR |
| ----------------------- | ----------------------- | ---------- |
| 行 < 20k 且 格 < 250k   | `main`：主线程 Workbook | `main`     |
| 未达 stream 阈值        | `worker` + Workbook     | `main`     |
| 行 ≥ 50k 或 格 ≥ 150 万 | `worker` + Fast stream  | `stream`   |

<v-click>

注意区分 `mode` 与 `engine`：`mode` 是路由选择，`engine` 才标识实际产出字节的实现。

</v-click>

---

## 为什么引入单元格阈值

Workbook 路径成本近似由**单元格总量**决定，而非仅行数（Node 24.21 实测）：

| 规模                       | 路径        | 耗时 / 内存        |
| -------------------------- | ----------- | ------------------ |
| 40k 行 × 50 列（200 万格） | Workbook    | ~6.3s、RSS +1.2 GB |
| 同规模                     | Fast stream | ~1s、RSS +100 MB   |
| 60k 行 × 20 列（120 万格） | stream      | ~978ms、+58 MB     |
| 20k × 100（200 万格）      | Workbook    | ~3.2s / +258 MB    |

<v-click>

150 万格阈值挡住 200 万格宽表，给 100 万格留余量；
25 万格 Worker 阈值避免 300k 格以上主线程同步构建卡顿。

</v-click>

---
layout: section
---

# 三大写出引擎

modern-xlsx · fast-xlsx · Worker

---

## Workbook 路径：modern-xlsx (Rust + WASM)

<v-clicks>

- **批量 AOA 写入**：`sheetAddAoa` 一次写全表，比逐格 API 快一个数量级
- **样式索引缓存**：引擎 StyleBuilder 不去重，按 `JSON.stringify(style)` 缓存共享 styleIndex
- **合并区间线性化**：`addMergeCell` 内部 `includes` 去重是 O(n²)；
  4 万条合并 10s+ → 能力探测直写内部结构 + Set 去重，一次 push
- **稀疏行视觉补齐**：缺失值处创建无 `<v>` 的 `<c s>`，border/fill 视觉连续，
  `ISBLANK()/COUNTA()` 语义不变
- **超线性悬崖**：`toBuffer()` 约 5.5 万行后陡增 → 路由阈值设在 5 万行

</v-clicks>

---

## Fast stream 路径：纯 JS OOXML + fflate

<v-clicks>

- 不依赖 modern-xlsx 与 WASM，纯 JS 拼 OOXML，`zipSync(level: 1)` 低压缩换吞吐
- 10 万行 × 6 列约 **0.8s**；WASM 不可用时的兜底路径
- 仍支持：多级表头与合并、日期/数字 FormatSpec 存储语义、序号列
- 丢弃：`width` / `headerStyle` / `style` / `dataStyle` / `freezeRows` / `autoFilter`
  —— 通过 `degradedFeatures` 结构化上报，不静默
- 校验与 Workbook 共用同一套，避免"zip 成功但 Excel 打开报损坏"

</v-clicks>

---

## Worker 路径：协议、队列与取消

<v-clicks>

- **单文件自包含 ESM，零 import**：浏览器模块 Worker 解析不了裸说明符，
  所有依赖构建期打进 `export.worker.js`
- **共享 Worker + FIFO**：单请求在途，超时只对当前请求计时（postMessage 后才启动）
- **响应匹配**：校验 `worker` + `id`，旧 Worker 迟到消息不会错误结算新请求
- **payload 剥离**：函数 / AbortSignal / overlay 不可克隆，剥离失败会 `DataCloneError`
  静默降级回主线程，恰好抵消 Worker 的意义
- **超时即快速失败**：120s 超时标记 `noFallback`，主线程重跑只会把冻结搬回来

</v-clicks>

---

## 降级链与失败语义

```text
浏览器 Worker 失败
   ├─ 用户取消 → 结构化 AbortError，不进降级链
   ├─ 超时 / terminate（noFallback）→ 直接失败
   └─ 其他失败
        ├─ worker 内是 workbook → 主线程重跑（保样式）→ 仍失败 → Fast stream 兜底
        └─ worker 内是 stream → 主线程重试是同一份实现 → 失败即终态
```

<v-click>

降级成功的可观测性：`success: true` 且 `error` 携带降级原因
（`Fallback: styles stripped (fast stream). Reason: ...`），便于监控降级率。

</v-click>

---
layout: section
---

# 质量与一致性

把"成功但损坏"挡在构建之前

---

## 跨路径一致性被当作契约

<v-clicks>

- **进度契约**：每条路径（含失败、取消）最终恰好发一次 `onProgress(1)`
- **缺失值统一口径**：`null` / `undefined` / 空串 → 物理空单元格；
  `number` 不会把 `""` 变成 0，`padding` 不会填出 `"00000"`
- **日期 UTC 分量**：同一输入在不同时区、两条路径下存储与显示一致
- **数字全精度**：`decimals` / `thousands` 只是显示格式（numFmt），
  跨过 5 万行阈值不会出现"一侧舍入一侧全精度"
- **跨 realm**：iframe / `node:vm` 构造的 Date 不会落错分支

</v-clicks>

---

## 判损防护：两套 XML 策略 + 前置拦截

<v-clicks>

- **配置类字符串直接拒绝**：表名、`font.name`、`numFormat` 被清洗会改业务语义 →
  `assertXmlSafeText` 报错并给出码点（如 `U+0001`）
- **数据文本统一清洗**：`sanitizeXmlText` 删控制字符、孤立代理项换 U+FFFD，两路径一致
- **入口校验**：表名规则 / 大小写重名 / 合并区重叠（扫描线 + 最小堆，防 O(n²) 输入 DoS）/
  Excel 行列上限 / 样式枚举 / FormatSpec 形状
- **保留字段**：`__index__` 用户自带一律拒绝，避免数据被静默顶替仍返回成功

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
| 私有层内联 vs 独立发布 | 构建期打进业务包 dist         | 同页双包各持一份引擎（缓存去重）          |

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

# Backup

常量速查 · 追问备用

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

# 谢谢

Q&A
