<p align="center">
  <img src="apps/desktop/web/companion/pudding.svg" width="110" alt="Pudding" />
</p>

<h1 align="center">Pudding · 布丁</h1>

<p align="center">
  <strong>本地优先的 macOS AI 记忆与活 Wiki 中枢 —— 桌面随时聊，更能通过本地 MCP 直接接入 Codex、Claude Code、Cursor 等 Agent Harness。</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-macOS-1F1B16?style=flat-square" alt="macOS" />
  <img src="https://img.shields.io/badge/stack-Tauri%20%2B%20Rust-C8741E?style=flat-square" alt="Tauri + Rust" />
  <img src="https://img.shields.io/badge/storage-Local%20SQLite-4A6B5D?style=flat-square" alt="Local SQLite" />
  <img src="https://img.shields.io/badge/models-Ollama%20%C2%B7%20OpenAI%20%C2%B7%20DeepSeek-5E544C?style=flat-square" alt="Ollama, OpenAI, DeepSeek" />
  <img src="https://img.shields.io/badge/MCP-Ready-3F5A73?style=flat-square" alt="MCP Ready" />
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="#你是不是也受够了这些">为什么做布丁</a> ·
  <a href="#看一眼怎么用">看一眼怎么用</a> ·
  <a href="#30-秒跑起来macos">快速上手</a> ·
  <a href="#底层怎么做到">底层原理</a> ·
  <a href="#路线图">路线图</a>
</p>

---

现在的 AI 什么都记，偏偏记的都不是你想要的那样。随口问一句，长期偏好就被改得面目全非；新旧规则打架，回答前后横跳；存了几百个 PDF 和书签，两周后彻底吃灰；在 ChatGPT、Claude、Ollama、Codex 和 Cursor 之间切来切去，几个月的项目上下文说没就没。

**布丁**是你 Mac 本机的记忆与活 Wiki 中枢。平时在安静的桌面伙伴里聊天、丢入 PDF / 截图 / Markdown，同时通过内置的本地 MCP 服务（`pudding-mcp`）把你显式勾选的项目记忆与资料直接开放给 **Codex、Claude Code、Cursor 等 Agent Harness**。原文件纹丝不动，所有改动有出处、可撤销，你常用的 AI 工具共用同一份上下文。

不用注册云账号，不用先装 Obsidian（用 Obsidian 也可以可选只读挂载），也不用折腾 Docker、Python 或外部向量数据库。

## 你是不是也受够了这些？

这些不是拍脑袋想出来的需求，而是 Reddit、Hacker News、OpenAI 社区、V2EX、LINUX DO、知乎、少数派和小红书上天天被吐槽的真实问题：

- **“它为什么突然记住这个，却把我确认过的规则改糊了？”**
  黑盒摘要把精确要求揉成一片套话，随口一问就污染用户画像，新旧规则并存还反复横跳。
  *布丁给你留账本。* 每条记忆都能跳回原话；「本轮关联」严格区分*真发给模型的*和*仅本地命中的*；`before → after` 时间线把单次例外（「这次坐高铁」）和长期偏好分开；输入框旁还有「本轮不记录」开关。

- **“收藏夹越存越像吃灰坟墓，AI 自动摘要又满是幻觉。”**
  收集那一刻很爽，真要用的时候却得先记得自己存过什么；更怕自动标签碎成一团，幻觉和原文混在一起查不出出处。
  *布丁让原文件绝对只读。* PDF、Markdown 和截图永远不会被改写，要点沉淀在独立的**本地活 Wiki** 里，支持逐行 diff 审阅和一键「撤销整理」。

- **“换个模型上下文清零，自己维护记忆文件又像多份家务。”**
  绑死一家云端服务既怕涨价又怕关停，可天天手动同步规则文件谁也坚持不下来。
  *布丁把数据放在本地 SQLite + 纯 Markdown*，BYOK / Ollama 随时换模型；平时静默捕获只给轻提示，还能通过内置的 **`pudding-mcp`** 按项目显式共享给 **Codex、Claude Code、Cursor 等 Agent Harness**。

- **“全局知识图谱截图很好看，过几百个节点就是一团毛线球。”**
  大图根本没法日常找东西，扁平列表又容易丢掉“当初为什么这么选”和“还有什么没定”。
  *布丁先做可搜索列表和 1 跳局部关联。* 个人与项目空间天然隔离；当记录里只有决定而没有理由时，布丁会老实说「理由未知」，绝不拿技术手册瞎猜。

- **“别再给我推 AI 早报了，也别第一天就问我要一堆可怕权限。”**
  强刷存在感的每日简报很快变成噪音，让人觉得像在被监控。
  *桌面活动感知默认**关闭**。* 没有每日简报，新对话最多提示 1 条可隐藏的未完成事项；6 种安静的 SVG 姿态映射真实 Agent 状态，按 `Esc` 立刻回到编辑器。

## 看一眼怎么用

**第 1 天 — 拖个文件，像平时一样聊**
把 `offline-spec.pdf` 拖进去，说：「本地演示先用 SQLite，生产还是 Postgres。另外这周末坐高铁去，不开车了。」
布丁不会碰你的 PDF，会把项目决策单独记录，并把「坐高铁」当成这次行程的临时备注——你平时的自驾偏好不会被改写。

**第 2 天 — 按 `⌘N` 问，或者直接在编程 Agent 里查**
在布丁里问：「咱们当初为什么选 SQLite？手册里到底支不支持离线同步？」布丁召回决策、引用 PDF 里的准确段落，如果你当时没说过选型原因，它会老实告诉你「还没记录理由」，而不是自己编一套。
也可以在 **Codex、Claude Code、Cursor 或其他兼容 MCP 的 Agent Harness** 里通过 `pudding-mcp` 直接查同一个已显式共享的项目（`recall_wiki` / `fetch_memory`）；外部 Agent 提交的新建议（`store_memory`）会安全落入 **记忆 → 待处理** 等你确认。

## 里面有什么

- **本地 MCP 开放接入（`pudding-mcp`）** — 通过本地 stdio MCP 把显式勾选的项目记忆与已索引文档开放给 **Codex、Claude Code、Cursor 等 Agent Harness**。本地只存令牌摘要、随时一键吊销，外部 `store_memory` 提议先进入**待处理**审核。
- **可审计、可撤销的记忆** — 按空间管理决策、事件与偏好，带「本轮关联」、`before → after` 变化时间线、重复/冲突待审队列、撤销与零泄露遗忘。
- **只读资料 + 活 Wiki** — 本地 PDFKit/Vision OCR、`notes/` 逐行修改对比、多轮对话一键沉淀、已配置模型自动整理 Wiki，以及可选 Obsidian 只读挂载和隔离 `Pudding/` 导出。
- **安静的 macOS 桌面伙伴** — 6 套由真实 Agent 状态驱动的分层 SVG 姿态、菜单栏控制、`Esc` 收起、键盘操作、减弱动效，感知默认**关闭**。
- **原生轻量技术栈** — 基于 Tauri + Rust + SQLite + FTS5（[Rust Agent Runtime](crates/agent-runtime/src/runner.rs)）。无 Node/Bun sidecar、无 Python、无 Docker、无 Neo4j 或外部向量库。

## 30 秒跑起来（macOS）

**环境要求：** Xcode 命令行工具 · 稳定版 Rust · Node.js 22.19+ · `pnpm` 10 · 可选 [Ollama](https://ollama.com/)（`ollama pull qwen2.5:7b`）或云端 API Key

```sh
pnpm install --frozen-lockfile
pnpm tauri dev

# 构建独立调试 .app → target/debug/bundle/macos/Pudding.app
pnpm tauri build --debug --bundles app
```

> **还没配 Key 或装 Ollama？** 启动后直接选 **本地演示**，马上就能体验姿态切换、笔记整理和跨会话回忆。

**可以顺手试这 4 件事：**
1. 把 PDF、Markdown 或截图拖进 **知识库 → 文档**，点出处看原文，或一键 **撤销整理**。
2. 在任意回复下点 **存入笔记**（或沉淀多轮对话），保存前逐行看修改对比。
3. 发一句「我们决定 Atlas 采用 SQLite。我偏好简短的回复」，重启后按 `⌘N` 问「Atlas 项目决定用什么？」。
4. 在 **记忆** 里建个项目空间、给记忆挂上文档片段，再去 **记忆 → 全部** 搜 `SQLite` 看精确字符位置和 PDF 页码。

## 底层怎么做到

核心就一句话：**LLM 负责理解和提议，确定性 Rust 负责校验和兜底。**

```mermaid
flowchart TD
    S["会话、PDF、Markdown、网页归档、截图"] --> L0["L0 · 原始证据层\n不可变轮次与只读文件"]
    L0 --> L1["L1 · 事实与陈述记忆\n带版本的决策、事件、偏好、状态"]
    L0 --> L2["L2 · 共享语义层\n动态实体、主题与根证据关系"]
    L1 --> L2
    L2 --> L3["L3 · 活 Wiki 与持续维护\nIngest / Query / Lint 与差异草稿"]
    L0 --> L4["L4 · 有界自主检索\n6 个只读操作、证据清单与预算控制"]
    L1 --> L4
    L2 --> L4
    L3 --> L4
    L4 --> R["有据回答 + 版本化出处 + 未知项说明"]
    L4 -. "仅传最小复核线索" .-> L3
```

- **现在（`V0.3.0` · `e31934c`）** — [Rust Agent Runtime](crates/agent-runtime/src/runner.rs)、[本地上下文模块](crates/agent-core/src/context.rs)、[模型流式层](apps/desktop/native/src/providers.rs)、Swift OCR 工具和 SQLite 结构 v6（`workspace-m1/pudding.sqlite3`）均已在本机跑通，当前使用回复前本地规则 + 后台 LLM 提取 + 单轮聊天请求。
- **接下来（`v4` 提案）** — 用统一语义提取替换正则自动写入，补上 SQLite 共享语义层（动态实体/主题、根证据去重）、Wiki 持续维护和受限只读 Agent 自主检索。**Phase 0–4 零新增强制运行依赖**；可选本地向量检索（`sqlite-vec` + 本地 Embedding）要等 Phase 5 对照实验证实缺口再引入。详见 [MEMORY_ARCHITECTURE.md](docs/zh-CN/MEMORY_ARCHITECTURE.md) · [RUNTIME.md](docs/zh-CN/RUNTIME.md)。

## 路线图

**已合入 `main`（`V0.3.0` · `e31934c`）**
- [x] 安静的 6 态桌面伙伴、统一对话入口、`Esc` 收起、活动感知默认关闭
- [x] 本地 PDFKit/Vision OCR、Ollama 自动整理 Wiki、`notes/` 逐行 diff、多轮对话沉淀
- [x] 按空间隔离的记忆、`before → after` 时间线、重复/冲突审阅、单次行程例外、本轮不记录与零泄露遗忘
- [x] 可选 Obsidian 只读挂载 + 隔离 `Pudding/` 导出（含冲突跳过与撤销）
- [x] 内置 `pudding-mcp` stdio 服务，支持按项目显式勾选共享

**下一步（`v4` Phase 0–5 与 `V0.5`）**
- [ ] **Phase 0** — 修复确定性缺陷（误改写、周末日期锚点、统一 240 Unicode 标量备注上限）并冻结撤回规则
- [x] **Phase 1–2** — 统一只读证据查询、可重建按轮会话索引、6 个只读操作、证据清单、试配预算与已配置模型信任机制（`d559f66`）
- [ ] **Phase 3–4** — 动态实体/主题与根证据去重、统一 `claim` 提取（带行程兼容视图）、保护手工正文的 Wiki 持续维护（PR #16 进行中）
- [ ] **Phase 5 与测评** — 高信号核心回归集、**16 组原创合成场景（A–P）** + **6 位虚拟用户 90 天轨迹** + 受控对照阶梯（`FTS` → `+Wiki` → `+实体` → `+自主检索` → `+可选向量`）
- [ ] **V0.5 发布** — 将 v4 检索与 `claim` 接通桌面运行态与 `pudding-mcp`、完成 OpenAI/DeepSeek/自定义接口与 MCP 真实客户端实测、补齐 `LICENSE` 与独立 macOS `.dmg`

## 详细说明与运维指南

<details>
<summary>当前原型状态、限制与存储说明</summary>

- **模型接入**：**Ollama**（`qwen2.5:7b`）已端到端验证。OpenAI、DeepSeek 与自定义 Chat Completions 接口已接入本地存储与引用记录，待真实推理验证。
- **请求与文件限制**：单轮请求包含系统提示、当前输入、同会话最近最多 6 轮对话，加可选 1 条行程、最多 2 条记忆和 2 篇 Wiki 摘录。已准备的模型请求 5 分钟后失效。支持 UTF-8 Markdown、TXT、PDF、PNG、JPEG（上限 16 MiB）；未加密 PDF 上限 200 页与 32 个分段。
- **存储与许可证**：本地 SQLite（`workspace-m1/pudding.sqlite3`）、`notes/` 与 `credentials.json`（权限 `0600`）目前明文保存在 macOS 应用数据目录。新版从空工作区启动，不导入旧数据库。项目计划开源，许可证待定。

</details>

<details>
<summary>本机备份与恢复</summary>

打开**设置 → 本机备份与恢复 → 立即备份**。备份包含已保存会话与草稿、记忆、只读资料副本、Wiki 历史及布丁 Markdown 笔记，不包含模型设置、密钥和外部目录原文件。

选择备份时间并确认「恢复并重启」。正常恢复前会自动备份当前数据，重启后打开独立副本（`restored-<id>/`，由 `active-workspace` 指定）。当前工作区加载失败时，需另行确认跳过自动备份。外部目录需重新挂载。

备份以明文 SQLite 文件存于应用数据目录的 `backups/` 下，与工作区同盘。旧工作区保留在磁盘上；遗忘记忆不会清除历史快照。删除备份仅移除所选快照。

</details>

<details>
<summary>本地 MCP 服务（<code>pudding-mcp</code>）</summary>

macOS 应用内置 `pudding-mcp`。单独编译开发版运行 `cargo build -p pudding-mcp`。首次使用先启动桌面应用升级工作区，无需监听网络端口。

1. 在「记忆」中选中项目，打开**设置 → 本地 MCP 连接**，选择预设（Codex、Claude Code 或 Cursor），分别授予读取或提交建议权限。新项目默认不共享任何内容。
2. 点击「授权并生成配置」，选择「写入客户端配置」（预设客户端）或「复制配置」（也可用于其他兼容 stdio MCP 的 Agent Harness），并重启客户端。配置以 `PUDDING_MCP_TOKEN` 明文保存令牌，请勿提交到仓库。客户端名称只是授权标签，不验证进程身份。
3. 显式勾选要共享的已确认记忆与已索引文档（仅限本机内容和挂载目录不可共享；修改记忆会清除其共享状态）。外部客户端可能将结果发给自己的模型。
4. 用 `recall_wiki` 查询 `{"query":"SQLite"}`，用 `store_memory` 提交 `{"op_id":"atlas-1","kind":"decision","body":"Atlas 采用 SQLite"}`（仅重试同一次提交时复用 `op_id`）。在记忆页确认并勾选共享后，再用 `fetch_memory` 查回。
5. 点击「撤销授权」后令牌在下一次调用立即失效（需另行清理客户端配置）。恢复备份会清除所有授权与共享清单。上述控制无法隔离同一 macOS 用户下其他进程对本地文件的访问。

</details>

<details>
<summary>Obsidian 只读挂载与隔离 <code>Pudding/</code> 导出</summary>

打开**知识库 → 文档 → 挂载目录**选择笔记库或子目录。布丁在 SQLite 中保存目录位置和 Markdown 副本。挂载与刷新均不调用模型；可在「文档」中逐篇纳入 Wiki 或撤销贡献。

- 一次挂载一个目录并手动刷新。修改或移动会撤下旧版 Wiki 贡献，未变笔记保留原结果。读取失败保留上次快照。
- 仅包含非空 UTF-8 `.md` 与 `.markdown` 文件；跳过隐藏项、符号链接、多重硬链接与 `Pudding/` 子目录。限制：**单文件 16 MiB、总计 128 MiB、5,000 篇**。
- 显式 `Pudding/` 导出将本地 Wiki 写入隔离子目录，不触碰外部原文件；检测到外部编辑时跳过覆盖，未改动导出支持一键撤销。
- 确认「解除挂载」会移除本地副本及对应 Wiki 贡献，保留原文件、独立导入、个人笔记和历史会话。

</details>

<details>
<summary>云端权限、Wiki 整理与服务商验收</summary>

- **Ollama（本地）**：自动整理导入文件、归档网址与加入资料库的笔记，并可参考已有标题和摘录生成跨资料综述（综述超时仍保留已完成主题）。
- **云端逐篇确认（默认）**：每次确认仅发送当前文档提取文本、整理指令及该文档前面分块生成的主题。历史标题、摘录和跨资料综述留在本机，同名主题在本机合并。
- **云端自动整理（可选）**：在**设置 → 云端 Wiki 整理**开启「自动发送新导入的资料」。修改模型 ID 或自定义地址会重置该选项。挂载和刷新不会触发整理。
- **限制与取消**：每篇最多 32 个分块、限时 15 分钟（本地综述最多 2 分钟）。可在「文档」取消排队或运行中任务，或重试失败项。取消或撤销无法收回已发送至服务商的内容。收藏网址仍会请求原网站。
- **全局记忆提取**：**设置 → 模型服务 → 自动提取记忆（所有模型）**默认开启（保留旧的按服务关闭记录）。进行中任务绑定原回合模型；新回复可在同会话跨模型共享最近最多 3 条用户提问，仅限同一空间。在**记忆 → 待处理**集中审阅疑似重复、冲突与 MCP 提议。
- **服务商实测**：密钥仅在设置中输入（明文存于 `credentials.json`，权限 `0600`；自定义 Base URL 省略 `/chat/completions`）。分别对 OpenAI、DeepSeek 与自定义接口验证：新建会话一次发送即开始流式回复；手选合成记忆确认随消息发出；验证自动引用无需确认，检查发送记录及手动模式。

</details>

<details>
<summary>检查与测试</summary>

```sh
pnpm test
cargo test --workspace
pnpm build
cargo clippy --workspace -- -D warnings
pnpm arch:check
pnpm arch:test

# 可选真实 Ollama 测试（需本机运行 Ollama 并安装 qwen2.5:7b）
cargo test -p pudding local_stream -- --ignored
cargo test -p pudding local_wiki -- --ignored
```

</details>

## 文档索引

| 想看什么 | 文档 |
| --- | --- |
| 现在做到哪了、接下来干什么 | [开发进度](docs/zh-CN/PROGRESS.md) |
| 已经拍板的产品方向 | [产品愿景与决策](docs/zh-CN/PRODUCT.md) |
| 分阶段验收与测评设计 | [MVP 范围与验收](docs/zh-CN/MVP.md) |
| 数据流、Wiki 安全与权限边界 | [架构提案](docs/zh-CN/ARCHITECTURE.md) |
| v4 动态记忆、活 Wiki 与自主检索 | [记忆与活 Wiki 架构提案](docs/zh-CN/MEMORY_ARCHITECTURE.md) |
| Rust 运行时、上下文压缩与语义层 | [Runtime 与记忆图谱提案](docs/zh-CN/RUNTIME.md) |
| 角色姿态与交互设计 | [交互设计](docs/zh-CN/DESIGN.md) |
| 多语言规则 | [国际化规范](docs/zh-CN/I18N.md) |
| 代码助手怎么协作 | [协作约定](AGENTS.zh-CN.md) |
