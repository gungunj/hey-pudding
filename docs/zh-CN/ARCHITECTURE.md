# 客户端架构提案

[English](../en/ARCHITECTURE.md) · [文档首页](../../README.zh-CN.md)

目标是让角色在本地响应事件，只有需要理解语言或执行任务时才运行模型。当前采用 macOS、Tauri、Rust、React、TypeScript 与 SQLite 技术栈，持续优化透明窗口的焦点、拖动、多屏行为和空闲资源占用。

## 客户端源码目录

[main.tsx](../../apps/desktop/web/main.tsx) 启动目标窗口。前端测试统一放在仓库根目录的 [tests](../../tests) 下，按功能目录分组。运行 `pnpm test` 可执行全部前端测试，运行 `pnpm test tests/agent` 可单独检查 Agent。[styles.css](../../apps/desktop/web/app/styles.css) 统一维护公共样式和功能样式的加载顺序。

| 目录 | 职责 |
| --- | --- |
| [app](../../apps/desktop/web/app) | 窗口组合、导航与全局样式 |
| [agent](../../packages/agent-runtime) | 模型设置、回合调度与本地检索 |
| [chat](../../apps/desktop/web/chat) | 输入框、引用选择、会话状态与持久化 |
| [knowledge](../../apps/desktop/web/knowledge) | 资料导入、Wiki 索引、阅读与修订 |
| [memory](../../apps/desktop/web/memory) | 按空间管理记忆列表、变更时间线、待处理审阅、撤销与遗忘 |
| [notes](../../apps/desktop/web/notes) | 笔记编辑、修改对比与来源关联 |
| [companion](../../apps/desktop/web/companion) | 桌宠交互、姿态与图形资源 |
| [shared](../../apps/desktop/web/shared) | Markdown 渲染、翻译与桌面窗口接口 |
| [prototype](../../apps/desktop/web/prototype) | 仅开发环境可用的设计预览 |

## 已实现的对话路径

React 管理设置、引用记录与流式展示。[上下文模块](../../crates/agent-core/src/context/budget.rs) 从当前会话选取最近最多 6 轮未附引用的模型问答，输入上限为 16,000 字节，含引用和历史合计最多 24,000 字节。模型没有工具执行、活动感知或直接写入记忆的权限。

[前端回合入口](../../packages/agent-runtime/pi/piRuntime.ts)在桌面端将自动记忆与 Wiki 检索统一交给 [Rust 执行控制器](../../apps/desktop/native/src/harness.rs)（`RetrievalSession`）完成，并将完整引用集合纳入 `outbound::Guard` 绑定与校验后回传权威 `sent` 审计明细给前端，再交由 [Rust 运行时](../../crates/agent-runtime/src/runner.rs)流式执行。桌面端通过 `DesktopSecurityGate` 复核该 guard，浏览器/非桌面环境保留[本地检索](../../packages/agent-runtime/context/retrieval.ts)。

[自动记忆提取](../../apps/desktop/native/src/memory_extract.rs)在工作区备份外以 `memory-grants/global` 保存全局[开关](../../apps/desktop/native/src/memory_extract/permission.rs)，默认开启，并保留旧的按服务关闭记录直到手动覆盖。Rust 将成功回合绑定到原模型、空间、会话和问题。切换当前模型不会取消进行中的提取；更换或删除密钥以及关闭开关会取消待处理任务并清空临时上下文。可用历史为同一会话中跨模型的最近最多 3 条用户提问，仅限同一空间（不回填）。标记 `noRecord` 的轮次同时跳过前端规则、行程写入、模型提取及后续轮次的历史回看，但保留聊天记录与既有外发规则。提取提示词会附带这些符合条件的历史轮次中已保存且未编辑的记忆，同一空间内的原生提取只对忽略大小写和空白差异后正文相同、事件时间一致的记录自动去重，追加独立来源。发送、重试和写入前重新检查来源与授权；关闭开关无法收回已发出的内容。

“记忆 → 待处理”按空间汇总本地规则、模型提取、同键冲突和 MCP 提议。服务端在分页前按筛选条件（`all`、`ongoing`、`pending`、`recent`）过滤，并按空间统计完整待处理数。`review` 模式下 `fetch` 支持更大分页（最多 50 条、32 KiB）并同步检索关联的活跃原话，普通 `recall` 仍保持 5 条、8 KiB 上限。[本地比较](../../crates/agent-core/src/memory/service/review.rs)结合领域词面（出行方式、回复风格、语言、住宿）、常用前缀剥离、中文双字片段、正文包含、词语重合、否定、数字及日期变化提示可能的重复或冲突。待处理候选不参与常规召回。用户可直接接受新变更（`replace`）、编辑合并内容并选择日程、分别保留或忽略新记忆。处理时在事务内复核双方版本，在变更时间线记录 `before`/`after` 快照与来源 `turn_key`。合并保留双方证据及仅本地限制，支持撤销。分别保留时原记录继续持有唯一业务键。单次例外表述（如「这次」「this time」）在规则和 `store` 层均被拦截，不会写成长期偏好，而是更新当前行程的 `note` 字段（SQLite 结构版本 6）。MCP 提议仍需用户确认。

1. [Agent](../../crates/agent-core/src/context.rs) 组合[编译时嵌入的提示词](../../crates/agent-core/prompts/system.md)和历史问答。自动匹配或用户指定的行程与 Wiki 摘录作为用户消息中的数据传入，云端发送前再次核对引用是否有效。
2. [执行控制器](../../apps/desktop/native/src/harness.rs) 将不可变请求绑定到所选模型地址，限 5 分钟内使用一次。自动引用和 Wiki 整理使用已配置模型，无需弹窗确认。密钥以明文存放在应用本地的 `credentials.json` 中，文件权限为 `0600`。发送时禁止重定向。
3. [模型适配层](../../apps/desktop/native/src/providers.rs) 增量解析 SSE，界面仅显示文本增量。只有明确正常结束的非空回复才会写入会话。取消或超过 120 秒会停止接收并保留草稿。

## 已实现的本地存储与出行记忆

[会话保存](../../apps/desktop/web/chat/workspace.ts) 合并写入期间的变更，发送改动的草稿、新增轮次和记忆操作。[Rust 存储层](../../crates/agent-core/src/storage.rs) 在同一 SQLite 事务内写入这些变更。版本冲突时拒绝覆盖。读取失败时，当前窗口以临时会话启动。

[M1.1 本地记忆服务](../../crates/agent-core/src/memory/service.rs) 使用独立的 `workspace-m1/pudding.sqlite3`。桌面主窗口通过 `memory_request` 调用记忆与授权操作。空间管理、检索、查看、本轮上下文（`turn_context`）、变更同步、记录、确认、拒绝、纠正、改期、撤销、遗忘共用同一事务边界。`turn_context` 按发送时记录的 `id`、`scope_id` 与版本号核验记忆，区分 `current`、`historical`、`unavailable` 与 `forgotten`，不以当前正文替代不可用的旧版本，也不在忘记后返回正文、标题或日期；并按空间隔离拦截跨空间非偏好记录，返回本轮新增、更新与待确认变化。会话绑定空间。前端仅保存新增轮次的规则提取结果和显式修改，工作区快照不接受记忆数组。操作号支持重试，版本号用于检测并发修改。检索使用 FTS5 和有界短词匹配，单页最多 5 条、8 KiB。聊天规则识别意图和日期，Rust 核对空间、状态、证据和版本。

运行时在准备请求时保存引用的 ID、空间与版本。只有 `[[标题]]`、`《Wiki 标题》` 等明确标记才计为引用。提取通知仅在对应会话和空间显示。聊天写入在现有变更回执中保存主来源轮次 `turn_key`。行程确认绑定已验证的答复，本地修改通过 `context.tripChangeId` 标明对应行程。面板跳过缺少轮次关联的写入（包括旧回执），不根据消息顺序推断写入。撤销要求原始回执、可用的逆操作和一致的版本，无法撤销时不会执行遗忘。

[证据与来源](../../crates/agent-core/src/memory/service/origin.rs) 关联原消息、资料片段、Wiki 修订或用户操作。移除来源会清理证据，最后一份消失时撤回结论。纠正会保留前一版本，`inspect` 沿 `supersedes_id` 链按时间倒序返回包含 `before`/`after` 对比、时间与来源的完整时间线。遗忘会清除正文、事件数据、索引及无其他引用的被替代前版，并将相关历史记录脱敏（`result='{"redacted":true}'`、`inverse=NULL`）。原始会话、独立笔记与只读资料保留。[模型发送检查](../../crates/agent-core/src/memory/service/outbound.rs) 在请求准备与发送时复核依赖。项目不自动拼入其他空间的 Wiki。

[M1.2 原文索引](../../crates/agent-core/src/memory/chunks.rs) 按字符位置分块并通过 FTS5 检索。[M2 本地 MCP 服务](../../apps/mcp-server/src/main.rs) 通过 stdio 处理请求。桌面端管理授权和逐项共享，数据库只保存令牌摘要。每次调用重新解析当前工作区，在同一 SQLite 事务内校验授权和数据版本。外部建议经记忆服务写入待审核记录，标明客户端和操作号。

[本地规则](../../packages/agent-runtime/memory/memory.ts) 仅从用户原话识别出行线索，保留会话 ID 和轮次序号。布丁在对话里询问日期，只接受原会话中紧接着的确认。切换话题不会触发确认。已确认的日期与时区决定是否展示地图。桌面窗口只读取地图开关。撤回和过期清除行程，删除来源也会清除行程。通用语义检索和多事件管理仍是提案。

> **计划替换：** 回复前本地正则自动写入、前端快照差分指令与单次提取，计划按[记忆、活 Wiki 与自主检索架构提案](MEMORY_ARCHITECTURE.md)重构为统一的语义提取、确定性校验与原子写入链路。

## Obsidian 只读目录

[挂载模块](../../apps/desktop/native/src/knowledge/vault.rs) 只接受 macOS 系统选择器返回的目录。Rust 记录根路径、设备和目录标识，前端只收到库名、相对文件名、数量和版本令牌。刷新时逐级打开目录，禁止跟随符号链接。后台扫描完成后，单个事务校验版本、更新副本并撤下已失效的 Wiki 贡献及相关综述。解除挂载使旧扫描失效。挂载副本的标识包含目录、相对文件名和内容，与手动导入的副本分开管理。

## 数据流与职责

```text
当前原型（e31934c）：
Chat → 本地检索 + 来源校验 → 模型流式回复 → 后台记忆提取 / 待处理审阅 → 主题与桌面姿态
只读资料（导入 / Obsidian 挂载）+ 多轮对话沉淀 → 本地 Wiki 整理与修订 → 可选 Pudding/ 导出
已确认记忆 + 已索引文档（按项目显式共享）→ 本地 MCP 服务（pudding-mcp）→ Codex / Claude Code / Cursor 等 Agent Harness

目标 v4 共享语义链路（提案）：
L0 原始证据（会话、资料、网页归档、快照）
  → L1 事实与陈述记忆  ─┐
  → L2 共享语义与时序层（实体、动态主题、本体、根证据关系）
  → L3 活 Wiki 与持续维护（Ingest / Query / Lint、差异草稿）
  → L4 受限 Agent 自主检索（6 个只读操作、证据清单、预算控制）
  → 有据回答 + 版本化出处 + 未知项说明
```

**职责切分（目标）：** LLM 负责提出结构化候选和规划有界只读查找；确定性 Rust 负责校验结构、计算日期与时区、执行权限与空间隔离、运行原子 SQLite 事务，并保障撤销与零泄露遗忘。Memory、Wiki 与 Sources 共享读侧语义理解，写入权限与生命周期保持独立。

| 模块 | 负责 | 边界 |
| --- | --- | --- |
| 桌面与主窗口 | 展示姿态、主题、对话流与后台进度 | 使用同一份状态。动画不触发推理。 |
| 感知 | 订阅获准来源，先过滤排除项，再做本地聚合 | 默认关闭。撤权时取消订阅并清空未处理队列。 |
| 记忆 | 记录事件来源、确认状态、有效期、纠正历史 | 线索只能请求确认。过期或撤销事件不能恢复主题。 |
| 共享语义层 *（提案）* | 实体、动态主题、带类型关系、根证据依赖 | 位于 SQLite 内的读侧对齐层，不合并写权限、不复制正文。 |
| 知识 | 管理来源、文档、版本、反向链接和搜索 | 只写获准目录。原文引用可定位到消息或导入片段。 |
| Agent 循环 | 组装必要上下文，检查权限与预算，调用工具，校验结果 | 外部内容按资料处理。工具调用须单独通过授权检查。 |
| 适配器 | 声明可用能力，映射外部任务 ID、状态和结果 | 缺失能力显式降级，不能把启动应用当作完成任务。 |

### 目标语义、记忆与活 Wiki 架构（提案）

完整设计见[记忆、活 Wiki 与自主检索架构提案](MEMORY_ARCHITECTURE.md)与[Runtime 提案](RUNTIME.md)。核心边界：

- **SQLite + FTS5 共享契约（Phase 0–4 零新增强制依赖）**：通过 `SourceRef`、`EvidenceSpan`、`SemanticMention`、`Relation`、`Derivation`、`RetrievalHit` 与 `ChangePlan` 衔接 Memory、Wiki 与 Sources，不引入 Neo4j、独立向量服务或 Python 运行时。可选本地向量检索（`sqlite-vec` + 本地 Embedding）后置至 Phase 5，仅在对照测评证实缺口时启用。
- **动态领域、实体与主题**：不硬编码业务场景枚举；区分概念、产品型号与个人实例；将实体（身份）、主题（可重建视图）与空间（权限边界）解耦；按根证据去重，避免重复摘要多次计数。
- **受限 Agent 只读自主检索**：提供 6 个经宿主校验的只读操作（`search`、`read`、`expand_turn`、`resolve_entity`、`follow`、`timeline`），绑定本轮短编号、证据清单（`found`/`read`/`sent`/`cited`）、停止条件与试配预算（2 次规划、6 次本地读、2 段语义关系、8 KiB 摘录、8 秒主动超时）。分两步接入：先做宿主确定性联查，再接入可选本地规划器。
- **Wiki 持续维护**：围绕 Ingest / Query / Lint 提供增量检查、基于原文的遗漏与冲突诊断、撤回/遗忘时的同步失效，以及手工编辑保护（基准版本冲突检测 + 局部差异草稿；自动摘要不反向生成个人事实或自我背书）。

## 例子：一次事件如何结束

建议事件包含 `id`、`kind`、`sourceRef`、`status`、`endsOn` 和 `timeZone`。用户主动输入与获准的环境线索都可以发起确认。以用户确认的当地最后一天为准，次日零点失效。启动、恢复和日期变化时重新计算主题。用户可以提前结束或纠正事件，派生的提示随之清除。

## 文件与写入安全

1. 会话、事件、授权、任务以及可重建的搜索索引放在应用私有目录。Markdown 正文以磁盘文件为准。外部 Vault 只读取用户选定的范围，默认仅向获准的 `Pudding/` 写入。写入前验证解析后的实际路径。
2. Wiki 优先匹配已有主题。保存草稿时记录目标、来源、基础版本和操作 ID。展示修改差异，并把提议、确认项与冲突分开。拒绝则丢弃草稿。
3. 写入时核对文件版本。遇到外部修改则保留双方内容并要求重新合并。成功后更新索引和双链，重复请求按操作 ID 去重。撤销前也要核对版本。
4. 原消息被删除后，引用显示「来源已删除」。提示用户检查相关笔记，不用缓存还原已删除的内容。私有会话全文不随笔记导出。

## 权限与失败处理

模型信任仅适用于空间内已开启的 AI 功能。发送前核验目标和来源版本。`local_only` 可见性仍限制 MCP 共享。活动感知、外部写入和委派需单独授权。模型不可用时仍支持阅读、编辑和本地搜索。日志默认省略原始标题、对话与密钥。

任务经过提议、授权、执行和结果审阅。循环有步数与时间上限。提交后连接中断时显示「结果未知」，先查询任务 ID，避免重复执行。只有收到终止确认才能显示「已取消」。具体集成和预算留待原型验证。

## 架构检查

中英文共用[自动生成的架构清单](../architecture-facts.md)。结构变更后执行 `pnpm arch:docs`，审阅差异，再执行 `pnpm arch:check` 和 `pnpm arch:test`。需要完整 Git 历史、已安装的 pnpm 依赖和稳定版 Cargo。本地默认与当前分支和 `origin/main` 的共同祖先比较，也可用 `ARCH_BASE` 指定基准提交。

- 清单列出工作区 crate、直接生产依赖名称、TypeScript 模块及导入（含类型）、文件循环和桌面命令注册表。扫描范围包括 Web 应用和 packages 下使用字符串字面量的导入、再导出和动态导入。文件循环不计显式的 `import type` 和 `export type` 声明。
- CI 对比合并结果和目标提交，检查新增的文件或模块循环边、过期清单、本文失效的相对链接，以及 Apple Silicon macOS 上 agent-core 和 pudding-mcp 禁止引入的传递生产依赖。允许逐步减少已有循环边。在任务摘要中审查新增依赖和命令变化。
- 权限、职责归属和行为变化需要对照双语文档人工复核。自动生成的事实无法证明文字说明、授权和业务逻辑正确。并行任务使用独立 worktree，开发前协调共享接口。解决冲突后重新生成清单。

目标为 main 的 PR 会检查非合并提交的标题、PR 标题和[模板](../../.github/pull_request_template.md)的四个部分。要强制执行集成检查，需在仓库规则中将 **Architecture Diff**、**Commit and PR checks** 和原有测试任务设为必需，并要求分支保持最新或使用合并队列。治理规则变更应单独评审。工作流文件不会自动配置仓库规则。
