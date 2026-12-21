# Agent Runtime 与记忆图谱提案

[English](../en/RUNTIME.md) · [文档首页](../../README.zh-CN.md) · [架构提案](ARCHITECTURE.md) · [MVP 验收](MVP.md)

> 状态（`e31934c`）· 仓库已包含 `crates/agent-runtime` 初始脚手架、`SecurityGate` 与 [005_runtime_compaction.sql](../../crates/agent-core/src/migrations/005_runtime_compaction.sql)（以及随后的 [006_event_note.sql](../../crates/agent-core/src/migrations/006_event_note.sql)）。桌面聊天目前仍走单轮路径，`DesktopSecurityGate` 拒绝工具调用并传入空的 `active_sources`。下文的多步运行时、自主检索与共享语义层仍为提案；语义提取、Wiki 持续维护与测评详情见[记忆、活 Wiki 与自主检索架构提案](MEMORY_ARCHITECTURE.md)。

本文沉淀 Pudding Agent Runtime 的技术选型结论、方案 D（`rig-core` + 轻量 Tokio Middleware）的接口与表结构草案，以及 V0.7 记忆图谱演进方案，作为后续重构的设计依据。

## 选型背景与架构基线

围绕长对话自动压缩、多步工具执行、后台任务恢复与隐私遗忘治理，本轮对比了 Pi 完整 SDK、DSH、Rig Harness、OpenHuman（TinyAgents）与自研轻量 Runtime，并评估了桌面 UI（Tauri vs GPUI）及 SQLite 迁移分层。

| 维度 | 决策 | 依据与权衡 |
| --- | --- | --- |
| 桌面壳与 UI | 保留 **Tauri + React** | 桌宠透明悬浮窗、6 态 SVG 姿态、Markdown/Diff 预览与无障碍是 WebView 强项；GPUI 虽内存更低，但组件生态尚在 pre-1.0 且重写成本高。常驻内存可通过关闭工作台时销毁工作台 WebView 缓解 |
| 核心层 | 继续下沉至 `crates/agent-core` | 保持业务与桌面壳解耦，为后续 CLI 或其他壳保留复用空间 |
| 方案 A（Pi 完整 SDK） | **不采用** | 完整 SDK 依赖 Node/Bun sidecar，且会话 JSONL 与压缩记录脱离 Rust 治理，与外发授权和记忆遗忘边界冲突；目前 [piRuntime.ts](../../packages/agent-runtime/pi/piRuntime.ts) 仅作为单轮生命周期壳 |
| 直接依赖 OpenHuman / TinyAgents | **不采用** | 虽为纯 Tokio 分层 Middleware，但整套仓库及其子模块为 `GPL-3.0-only` 且未发布到 crates.io，依赖多个嵌套 submodule 和 workspace `[patch]`，协议与维护成本过高；仅借鉴其设计思想 |
| 方案 C（Rig Harness） | **备选验证** | 协议宽松、压缩与恢复测试较扎实，但引入 Bevy ECS 调度心智与 0.x 破坏性变更风险；仅在需要复用其现成插件时做 2 天限时 Tauri 嵌入验证 |
| 方案 D（`rig-core` + 轻量 Tokio Middleware） | **推荐** | 零 ECS、无 GPL 传染、无 sidecar，完全掌控外发审批与记忆遗忘闭环；代价是需自行实现约几百行的 token 预算切分与工具配对安全压缩逻辑 |
| SQLite 迁移 | 统一 append-only SQL 迁移 | 借鉴 `fastrepl/anarlog` 的分层原则，[crates/agent-core/src/migrations](../../crates/agent-core/src/migrations) 已形成从 `000_base.sql` 到 [006_event_note.sql](../../crates/agent-core/src/migrations/006_event_note.sql) 的编号迁移序列；后续所有结构变更继续遵守 additive-only 规则 |

隐私授权、原始资料绝对只读与记忆遗忘零残留属于硬性验收条件，不以其他维度得分抵消。

## Crate 边界与依赖分层

[crates/agent-core/Cargo.toml](../../crates/agent-core/Cargo.toml) 目前是纯同步 crate，并被 [apps/mcp-server](../../apps/mcp-server/src/main.rs) 直接依赖。为避免给独立 stdio MCP 服务引入异步运行时与 HTTP 客户端依赖，新增独立 crate `crates/agent-runtime`：

```text
apps/desktop/native (Tauri 壳 + 审批交互 + 事件推送)
        │
        ▼
crates/agent-runtime (方案 D：Tokio Loop + Middleware + Compaction + rig-core)
        │
        ▼
crates/agent-core (SQLite 存储 + 统一迁移 + Memory/Wiki + outbound::Guard)
        ▲
        │
apps/mcp-server (独立同步 stdio MCP 服务，不受异步依赖影响)
```

- `apps/desktop/native` 只负责窗口、钥匙串、事件转发与托管 `crates/agent-runtime` 的运行句柄。
- `crates/agent-core` 继续持有全部持久化 schema、迁移、记忆/Wiki 领域逻辑与来源校验。
- `apps/mcp-server` 维持同步轻量编译与现有显式共享授权边界。

## 核心接口设计

### 封闭来源枚举与可追踪引用

所有进入模型上下文的内容片段必须携带来源类型与稳定标识，编译器强制 `match` 穷举：

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ContentOrigin {
    User,
    Memory,
    Wiki,
    Tool,
    Summary,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum SourceRef {
    Turn { chat: i64, step: i64 },
    Memory { scope_id: String, id: String, version: i64 },
    Wiki { page: String, version: Option<i64>, material_ids: Vec<String> },
    Material { id: String },
    Summary { id: String },
}
```

### 强制安全网关 `SecurityGate`

借鉴「Runtime 只问，不决定」原则，宿主构造 Runtime 时**必传** `SecurityGate`（不使用 `Option<Gate>` 默认放行），任何校验异常一律 **fail-closed（拒绝发送）**：

```rust
pub enum ModelCallKind {
    ChatTurn,
    CompactionSummary,  // 压缩摘要请求同样纳入外发审计
    RetrievalPlanning,  // 独立目的与来源快照，禁止冒用聊天/提取授权
    WikiMaintenance,    // 用于诊断或差异草稿的独立目的与来源快照
}

pub struct OutboundModelRequest {
    pub kind: ModelCallKind,
    pub destination: String,
    pub is_local: bool,
    pub messages: Vec<TaggedMessage>,   // 每条消息附带 origin + Vec<SourceRef>
    pub active_sources: Vec<SourceRef>, // 本次请求实际携带的全部来源
}

pub enum GateDecision {
    Allow,
    RequireUserApproval { preview_id: String, added_sources: Vec<SourceRef> },
    Deny { reason: &'static str },
}

#[async_trait::async_trait]
pub trait SecurityGate: Send + Sync {
    /// 每次模型调用前必检（含多步工具循环中的后续调用与压缩摘要调用）
    async fn authorize_model_call(
        &self,
        ctx: &RunContext,
        req: &OutboundModelRequest,
    ) -> Result<GateDecision, RuntimeError>;

    /// 每次工具执行前必检（区分只读、外发与写入权限）
    async fn authorize_tool(
        &self,
        ctx: &RunContext,
        call: &ToolCallRequest,
    ) -> Result<GateDecision, RuntimeError>;

    /// 工具输出或外部内容进入上下文前检查
    async fn screen_input(
        &self,
        origin: ContentOrigin,
        text: &str,
    ) -> Result<ScreenOutcome, RuntimeError>;
}
```

与现有实现的衔接约束：

- 现有 [outbound.rs](../../crates/agent-core/src/memory/service/outbound.rs) 将 `Guard` 绑定到单次请求。V0.6 将其升级为「**本轮（Run）+ 已批准 `SourceRef` 集合 + scope `sequence`**」：同一轮多步调用中，若无新增未批准来源且已有记忆/Wiki 版本未变化，可复用本轮授权；一旦工具召回新资料或触发云端压缩摘要，必须返回 `RequireUserApproval` 挂起等待确认。
- 规划（`RetrievalPlanning`）与维护（`WikiMaintenance`）调用必须显式声明各自的目的、来源快照与范围，绝不复用聊天或记忆提取授权，也不得用空的 `active_sources` 列表授权新的读取或外发。
- 继续遵守 [budget.rs](../../crates/agent-core/src/context/budget.rs) 中的隔离约束：用户资料、记忆、Wiki 与工具输出只放入 `user` / 工具消息，绝不拼入 `system` role。

### 只读自主检索会话（提案）

`crates/agent-runtime` 将在不复用 [runner.rs](../../crates/agent-runtime/src/runner.rs) 上下文溢出重试循环、也不在 `DesktopSecurityGate` 放开通用工具的前提下，另设**只读检索会话**，仅暴露 6 个经宿主校验的窄化只读操作（`search`、`read`、`expand_turn`、`resolve_entity`、`follow`、`timeline`）：

- **本轮短编号**：宿主发放绑定空间、作用域、用途与内容版本的短编号，模型不能传入 SQL、任意路径或跨空间 ID。
- **两步接入**：第一步为宿主控制的确定性多来源本地联查（零规划模型调用）；第二步接入可选受限**本地模型规划器**，不可用、格式异常或超时时回退第一步。首版不包含云端规划。
- **试配预算与停止条件** *（拟议初始值）*：最多 **2 次规划**、**6 次本地读操作**、**2 段语义关系**、累计供规划器读取摘录 **8 KiB**、主动检索时间 **8 秒**（审批等待暂停计时）。证据足够、连续 2 步无进展、同版本重复操作、歧义、超时、撤权或取消时立即停止。
- **读写分离**：检索会话零写/改/删权限，返回证据清单（`found`、`read`、`authorized`、`sent`、`cited`）及最终获准引用。完整规则见 [MEMORY_ARCHITECTURE.md](MEMORY_ARCHITECTURE.md#l4受限-agent-自主检索)。

### 线性 Middleware 管道

用固定顺序的 async trait 替代 Bevy ECS 调度：

```rust
#[async_trait::async_trait]
pub trait ModelMiddleware: Send + Sync {
    async fn before_model(&self, ctx: &mut RunContext, req: &mut OutboundModelRequest) -> Result<(), RuntimeError> { Ok(()) }
    async fn after_model(&self, ctx: &mut RunContext, resp: &mut ModelResponse) -> Result<(), RuntimeError> { Ok(()) }
    /// 模型返回上下文溢出错误时介入（触发压缩后允许重试）
    async fn on_overflow(&self, ctx: &mut RunContext, req: &mut OutboundModelRequest) -> Result<OverflowAction, RuntimeError> {
        Ok(OverflowAction::Propagate)
    }
}

#[async_trait::async_trait]
pub trait ToolMiddleware: Send + Sync {
    async fn before_tool(&self, ctx: &mut RunContext, call: &mut ToolCallRequest) -> Result<(), RuntimeError> { Ok(()) }
    async fn after_tool(&self, ctx: &mut RunContext, call: &ToolCallRequest, res: &mut ToolResult) -> Result<(), RuntimeError> { Ok(()) }
}
```

默认 `ModelMiddleware` 执行顺序固定为四段，便于单测与审计：

1. `ContextAssembleMiddleware`：读取 `status = 'active'` 的摘要、近期原始轮次与带 `SourceRef` 的 Memory/Wiki。
2. `CompactionMiddleware`：按 token 预算检查上下文压力（触发线参考 `min(80% window, 128k)`，尾部保留约 20k tokens，切分点绝不拆散 tool call 与 tool result 配对）；超限时生成摘要并落库；模型返回溢出错误时在 `on_overflow` 中执行一次「压缩 → 重试」。
3. `SecurityGateMiddleware`：调用 `SecurityGate::authorize_model_call` 复核来源、版本与外发授权。
4. `RigProviderMiddleware`：通过 `rig-core` 执行流式请求，绑定 `CancellationToken` 传播取消信号，并处理瞬时网络错误重试。

## SQLite 摘要与 `source_ids` 失效表

已作为 append-only 迁移文件合入 [005_runtime_compaction.sql](../../crates/agent-core/src/migrations/005_runtime_compaction.sql)（其后为 [006_event_note.sql](../../crates/agent-core/src/migrations/006_event_note.sql)）：

```sql
-- 1. 会话压缩摘要表
CREATE TABLE session_summaries (
    id                  TEXT PRIMARY KEY,
    chat                INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    scope_id            TEXT NOT NULL REFERENCES memory_scopes(id),
    start_step          INTEGER NOT NULL,
    end_step            INTEGER NOT NULL,
    parent_summary_id   TEXT REFERENCES session_summaries(id),
    body                TEXT NOT NULL,
    token_estimate      INTEGER NOT NULL,
    model               TEXT NOT NULL,
    status              TEXT NOT NULL CHECK (status IN ('active', 'stale', 'purged')),
    invalidation_reason TEXT,
    created_at          INTEGER NOT NULL DEFAULT (unixepoch()),
    invalidated_at      INTEGER,
    CHECK (start_step <= end_step)
);

CREATE INDEX idx_session_summaries_chat_active
    ON session_summaries(chat, status, end_step DESC);

-- 2. 摘要来源溯源表（独立关系表，避免 JSON 全表扫描）
CREATE TABLE summary_sources (
    summary_id      TEXT NOT NULL REFERENCES session_summaries(id) ON DELETE CASCADE,
    source_kind     TEXT NOT NULL CHECK (source_kind IN ('turn', 'memory', 'wiki', 'material')),
    source_id       TEXT NOT NULL,     -- turn: "<chat>:<step>", memory: memory.id, wiki: page, material: material.id
    source_version  TEXT,              -- 用于检测记忆纠正或 Wiki 修订版本漂移
    PRIMARY KEY (summary_id, source_kind, source_id)
);

CREATE INDEX idx_summary_sources_lookup
    ON summary_sources(source_kind, source_id);
```

### 三条核心不变量

1. **增量压缩来源并集（Union）**：旧摘要 `S1` 与新增轮次 `turns[k..n]` 合并压缩为 `S2` 时，`S2.parent_summary_id = S1.id`，且 `S2` 在 `summary_sources` 中继承 `S1` 的全部来源并集与本次新增轮次/引用来源。
2. **遗忘与删除同事务级联**：在遗忘记忆（写入 `memory_suppressions`）、删除只读资料或纠正记忆的同一 SQLite 事务中，通过 `idx_summary_sources_lookup` 查找关联 `summary_id` 并递归命中其子摘要：
   - 遗忘记忆或删除来源：将摘要设为 `status = 'purged'` 且 `body = ''`；配合 [storage.rs](../../crates/agent-core/src/storage.rs) 中已启用的 `PRAGMA secure_delete=ON`，从磁盘页抹除摘要正文。
   - 纠正记忆或更新 Wiki：将摘要设为 `status = 'stale'`、`invalidation_reason = 'source_updated'`。
3. **恢复时懒重算（Lazy Rebuild）**：下次组装上下文时仅读取 `status = 'active'` 的摘要；遇到 `stale` / `purged` 区间时，先从 `turns` 拉取原始轮次并经过 `outbound.rs` 的 `memory_suppressions` 过滤，仅当过滤后历史仍超预算时才重新触发摘要生成（且新摘要请求同样通过 `SecurityGate`）。

## 共享语义与时序关系层（提案）

在个人本地知识库（几百至数万节点）、单文件 SQLite、Phase 0–4 零新增强制依赖以及严格可遗忘约束下，方案对比如下：

| 方案 | 权衡与风险 | 结论 |
| --- | --- | --- |
| 独立图数据库（Neo4j / SurrealDB / Kuzu） | 增加体积与跨库事务；遗忘时需跨 SQLite 与图库同步清理，容易破坏一致性与 `secure_delete` | 不采用 |
| 重度 GraphRAG（全量 LLM 抽三元组 + 社区摘要） | Token 成本与噪声高；源资料遗忘时社区摘要难精准失效，破坏事实与建议分离 | 不采用 |
| 独立向量库（Qdrant / Milvus）/ 强制 Embedding | 增加运行复杂度与前期成本；应先验证 Wiki-First 与 Agent 自主 FTS 检索效果 | 后置（Phase 5 可选 `sqlite-vec` + 本地 Embedding） |
| SQLite 共享语义表 + `knowledge_edges` + `WITH RECURSIVE` | 零新依赖、单库事务级联清理、1～2 跳毫秒级，契合个人规模 | **采用** |

具体设计约束（与 [MEMORY_ARCHITECTURE.md](MEMORY_ARCHITECTURE.md) 对齐）：

- **节点复用与分阶段语义表**：保留 4 类核心节点（`memory`、`wiki`、`material`、`source`），按阶段追加 `claim_details`、`entities` / `mentions`（区分概念、产品型号与个人实例）、可重建 `topics` / `topic_members`、带类型的 `memory_links` / `knowledge_edges` 以及无环的 `Derivation` 反向依赖表。
- **边表与关系**：在同库新增 `knowledge_edges(id, scope_id, src_kind, src_id, dst_kind, dst_id, relation, origin, evidence_id, status, created_at)`；关系类型控制在 6 种：`evidenced_by`、`links_to`、`relates_to`、`depends_on`、`supersedes`、`conflicts_with`。
- **根证据去重与分层生成**：确定性边自动来自 `memory_evidence`、Wiki `[[wikilinks]]`、纠正版本链与同源共现。模型建议边标为 `origin = 'suggested'`，走确认/拒绝/撤销流程。派生链路（`原文 → 自动摘要 → 回答`）只计为 1 份根来源，绝不重复投票。
- **检索、失效与遗忘**：FTS5 / 精确 ID 召回（及可选 Phase 5 本地向量）后，用 `WITH RECURSIVE` 扩展 1～2 跳。遗忘、删除、撤回或纠正源记录时，在同一事务内更新 `Derivation` 依赖并级联删边。
- **UI 展示**：仅在记忆详情页或 Wiki 侧栏展示当前项为中心的 1～2 跳局部子图（最多 15～20 个节点），不做全库关系图。

## 模块变更清单

| 模块 | 处理方式 | 说明 |
| --- | --- | --- |
| `crates/agent-core/src/memory/`（含 [outbound.rs](../../crates/agent-core/src/memory/service/outbound.rs) 与 `memory_suppressions`） | 保留并扩展 | 复用遗忘抑制、版本校验与来源模型，补齐 claim/语义表、`Derivation` 失效与可重建会话索引 |
| `crates/agent-core/src/migrations/`（当前为 `000_base.sql`–`006_event_note.sql`） | 保持 additive-only | `005_runtime_compaction.sql` 与 `006_event_note.sql` 已合入，后续均以追加编号 SQL 演进 |
| `crates/agent-core/src/context/`（含 [budget.rs](../../crates/agent-core/src/context/budget.rs) 与 [gate.rs](../../crates/agent-core/src/context/gate.rs)） | 保留并扩展 | 延续 `system` 隔离规则，新增 `RetrievalPlanning` 与 `WikiMaintenance` 独立调用目的 |
| `apps/desktop/native/src/harness.rs` | 重构 | 将单次 `Prepared` 状态机（当前传入空 `active_sources`）升级为托管多步流式 `Run` 与只读检索会话 |
| `crates/agent-runtime` | 扩展 | 脚手架、Middleware、`SecurityGate` 与压缩已就位，新增只读自主检索会话、预算/停止控制与可选本地规划器 |
| `apps/mcp-server` | 保留 | 维持同步编译与显式授权模型；按需在后续版本扩展 CLI 子命令 |
| `packages/agent-runtime/pi/`（含 [piRuntime.ts](../../packages/agent-runtime/pi/piRuntime.ts)） | 验收后删除 | 移除 `@earendil-works/pi-agent-core` 与 `@earendil-works/pi-ai` 依赖，前端只保留事件订阅与 UI 状态 |

## 分阶段里程碑与风险

与 [MEMORY_ARCHITECTURE.md](MEMORY_ARCHITECTURE.md#4-分阶段实施路线) 中的 v4 Phase 0–5 对齐：

| 阶段 | 交付重点 | 验收目标 |
| --- | --- | --- |
| **Phase 0** | 修复确定性缺陷（误改写、周末日期锚点、统一 240 Unicode 标量备注上限）；冻结定位/空间/撤回规则；收口 [PROGRESS.md](PROGRESS.md) 中的 V0.5 发布项 | 普通聊天不被误拦，现有库平滑升级，MCP 实测通过 |
| **Phase 1** | 打通 Memory、Wiki、获准会话与原文定位的统一只读证据路径，并落实同步失效 | 零新增云请求，无依据时诚实回答未知，撤回立即生效 |
| **Phase 2** | 在 `crates/agent-runtime` 落地只读检索会话（按轮索引、6 个只读操作、证据清单、试配预算、可选本地规划器）与下方 M0 压缩遗忘测试 | 简单问题零额外调用，超时/取消/撤权干净终止，M0 自动化测试全过 |
| **Phase 3** | 共享语义层（`entities`/`mentions`、`topics`、`knowledge_edges`、`Derivation` 根证据去重）与稳定 `page_id` | 同名及概念/型号/实例保持分离，遗忘同事务断边 |
| **Phase 4A & 4B** | 统一 Memory 提取（`claim` + 行程兼容视图）与 Wiki 持续维护（遗漏诊断、差异草稿、人工正文保护） | 消除正则劫持，检出遗漏条件，拒绝过期基准版本覆盖 |
| **Phase 5** | 按需增强（云端规划、派生归纳、可选 `sqlite-vec` / 本地 Embedding、排序调优） | 仅在对照测评证实明确缺口时启用 |

主要风险与对策：

- **自动压缩产生额外云端外发**：`CompactionSummary` 强制经过 `SecurityGate`，并在设置中支持摘要优先使用本地 Ollama 模型，避免长历史默发云端。
- **遗忘后懒重算拖慢首字响应**：过滤后的原始历史若未超预算则不立即重算；确需重算时，角色姿态切为 `working` 并显示轻提示。
- **单库迁移与旧版兼容**：后续所有表结构变更只允许追加新编号 SQL 且默认 additive-only，避免清空用户工作区。

### M0 硬性自动化验收用例

1. **单次压缩后遗忘**：预置含唯一标记的记忆 → 压缩生成 `S1` → 遗忘该记忆 → 断言 `S1.status == 'purged'` 且 `S1.body == ""` → 下一轮发送给模型的请求中不包含该标记。
2. **二次增量压缩后遗忘**：`S1` 合并进 `S2` 后遗忘最早那条记忆 → 断言 `S1` 与 `S2` 同步失效并清空正文，标记不会通过 `S2` 复现。
3. **压缩与工具新来源外发复核**：云端模型下，触发摘要压缩或工具召回新资料时，`SecurityGate` 返回 `RequireUserApproval`，未获批准前不得发出请求。
