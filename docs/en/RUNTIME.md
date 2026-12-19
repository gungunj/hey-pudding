# Agent runtime and memory graph proposal

[简体中文](../zh-CN/RUNTIME.md) · [Overview](../../README.md) · [Architecture proposal](ARCHITECTURE.md) · [MVP scope](MVP.md)

> Proposal · Target architecture for V0.6–V0.7; current code still uses the single-turn Pi wrapper and local rule retrieval.

This document records the Pudding Agent Runtime selection conclusion, the interface and schema draft for Option D (`rig-core` + lightweight Tokio middleware), and the V0.7 memory graph proposal to guide future refactoring.

## Selection background and architecture baseline

To cover long-conversation compaction, multi-step tool execution, background task recovery and forgetting governance, this review compared the full Pi SDK, DSH, Rig Harness, OpenHuman (TinyAgents) and a lightweight custom runtime, alongside desktop UI options (Tauri vs. GPUI) and SQLite migration layering.

| Area | Decision | Rationale and trade-offs |
| --- | --- | --- |
| Desktop shell and UI | Keep **Tauri + React** | Transparent pet window, 6-pose SVG states, Markdown/Diff previews and accessibility fit WebView well. GPUI uses less memory, but its widget ecosystem is pre-1.0 and rewriting carries high cost. Idle memory can be mitigated by destroying the workbench WebView when closed |
| Core layer | Keep sinking logic into `crates/agent-core` | Decouples domain logic from the desktop shell so CLI or alternative shells remain viable |
| Option A (Full Pi SDK) | **Rejected** | Requires a Node/Bun sidecar and keeps session JSONL and compaction records outside Rust governance, conflicting with outbound approval and forgetting boundaries. Currently [piRuntime.ts](../../packages/agent-runtime/pi/piRuntime.ts) is only a single-turn lifecycle wrapper |
| Direct dependency on OpenHuman / TinyAgents | **Rejected** | Pure Tokio layered middleware is a clean design, but the repo and submodules are `GPL-3.0-only`, unpublished on crates.io, and tied together with nested submodules and workspace `[patch]` tables. Borrow the design patterns only |
| Option C (Rig Harness) | **Fallback evaluation** | Permissive license and solid compaction/recovery tests, but introduces Bevy ECS scheduling complexity and 0.x breaking changes. Consider only via a time-boxed 2-day Tauri embedding check if reusing its built-in plugins |
| Option D (`rig-core` + lightweight Tokio middleware) | **Recommended** | No ECS, no GPL contagion, no sidecar, and full control over outbound approval and forgetting. Trade-off: Pudding owns a few hundred lines of token-budget cut-point and tool-pairing compaction logic |
| SQLite migrations | Unified append-only SQL migrations | Borrowing the layering approach from `fastrepl/anarlog`, fold the inline tables in [storage.rs](../../crates/agent-core/src/storage.rs) into the numbered migration sequence under [memory/migrations](../../crates/agent-core/src/memory/migrations), keeping migrations additive-only |

Privacy authorization, strictly read-only raw sources and zero-residue forgetting are hard acceptance gates and cannot be traded off against other scores.

## Crate boundaries and dependency layering

[crates/agent-core/Cargo.toml](../../crates/agent-core/Cargo.toml) is currently a synchronous crate depended on directly by [apps/mcp-server](../../apps/mcp-server/src/main.rs). To avoid pulling async runtimes and HTTP clients into the standalone stdio MCP server, add a separate `crates/agent-runtime` crate:

```text
apps/desktop/native (Tauri shell + approval UX + event streaming)
        │
        ▼
crates/agent-runtime (Option D: Tokio loop + middleware + compaction + rig-core)
        │
        ▼
crates/agent-core (SQLite storage + unified migrations + Memory/Wiki + outbound::Guard)
        ▲
        │
apps/mcp-server (standalone sync stdio MCP server, free of async deps)
```

- `apps/desktop/native` owns windows, keychain access, event forwarding and the running handle for `crates/agent-runtime`.
- `crates/agent-core` continues to own persistence schema, migrations, memory/Wiki domain logic and provenance checks.
- `apps/mcp-server` stays lightweight, synchronous and bounded by its existing explicit-share authorization model.

## Core interface design

### Closed content origin enum and traceable references

Every piece of content entering model context must carry a closed origin tag and stable identifier so the compiler enforces exhaustive `match` handling:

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

### Mandatory `SecurityGate`

Following the principle that the runtime asks and never decides, hosts must pass a `SecurityGate` when constructing the runtime (no `Option<Gate>` default-allow), and any gate error **fails closed (denies outbound dispatch)**:

```rust
pub enum ModelCallKind {
    ChatTurn,
    CompactionSummary, // Compaction summaries are also subject to outbound audit
}

pub struct OutboundModelRequest {
    pub kind: ModelCallKind,
    pub destination: String,
    pub is_local: bool,
    pub messages: Vec<TaggedMessage>,   // Each message carries origin + Vec<SourceRef>
    pub active_sources: Vec<SourceRef>, // All sources actually included in this request
}

pub enum GateDecision {
    Allow,
    RequireUserApproval { preview_id: String, added_sources: Vec<SourceRef> },
    Deny { reason: &'static str },
}

#[async_trait::async_trait]
pub trait SecurityGate: Send + Sync {
    /// Required before every model call (including tool-loop follow-ups and compaction summaries)
    async fn authorize_model_call(
        &self,
        ctx: &RunContext,
        req: &OutboundModelRequest,
    ) -> Result<GateDecision, RuntimeError>;

    /// Required before every tool execution (separating read, outbound and write permissions)
    async fn authorize_tool(
        &self,
        ctx: &RunContext,
        call: &ToolCallRequest,
    ) -> Result<GateDecision, RuntimeError>;

    /// Screen tool outputs or external content before entering context
    async fn screen_input(
        &self,
        origin: ContentOrigin,
        text: &str,
    ) -> Result<ScreenOutcome, RuntimeError>;
}
```

Integration constraints with existing code:

- [outbound.rs](../../crates/agent-core/src/memory/service/outbound.rs) currently binds `Guard` to a single request. V0.6 upgrades this to "**run + approved `SourceRef` set + scope `sequence`**": within a multi-step run, calls may reuse approval only while no new unapproved sources are added and existing memory/Wiki versions remain unchanged. Whenever a tool retrieves new material or cloud compaction triggers, the gate returns `RequireUserApproval` and pauses for confirmation.
- Preserve the isolation rule in [budget.rs](../../crates/agent-core/src/context/budget.rs): user materials, memories, Wiki excerpts and tool outputs stay in `user` / tool messages and are never interpolated into the `system` role.

### Linear middleware pipeline

Replace Bevy ECS scheduling with fixed-order async traits:

```rust
#[async_trait::async_trait]
pub trait ModelMiddleware: Send + Sync {
    async fn before_model(&self, ctx: &mut RunContext, req: &mut OutboundModelRequest) -> Result<(), RuntimeError> { Ok(()) }
    async fn after_model(&self, ctx: &mut RunContext, resp: &mut ModelResponse) -> Result<(), RuntimeError> { Ok(()) }
    /// Hook when a provider returns a context-overflow error (allows compact-and-retry)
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

The default `ModelMiddleware` stack runs in four fixed stages for straightforward testing and auditing:

1. `ContextAssembleMiddleware`: loads `status = 'active'` summaries, recent raw turns and `SourceRef`-tagged memories/Wiki excerpts.
2. `CompactionMiddleware`: monitors token pressure (trigger around `min(80% window, 128k)`, retaining roughly 20k recent tokens without splitting tool-call/tool-result pairs), persists new summaries, and performs one compact-and-retry on provider overflow via `on_overflow`.
3. `SecurityGateMiddleware`: calls `SecurityGate::authorize_model_call` to re-check sources, versions and outbound approval.
4. `RigProviderMiddleware`: streams via `rig-core`, propagates cancellation via `CancellationToken`, and retries transient network failures.

## SQLite summaries and `source_ids` invalidation tables

Add as an append-only, additive-only migration `005_runtime_compaction.sql` under `crates/agent-core/src/memory/migrations/`:

```sql
-- 1. Session compaction summaries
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

-- 2. Summary provenance links (normalized table to avoid full-table JSON scans)
CREATE TABLE summary_sources (
    summary_id      TEXT NOT NULL REFERENCES session_summaries(id) ON DELETE CASCADE,
    source_kind     TEXT NOT NULL CHECK (source_kind IN ('turn', 'memory', 'wiki', 'material')),
    source_id       TEXT NOT NULL,     -- turn: "<chat>:<step>", memory: memory.id, wiki: page, material: material.id
    source_version  TEXT,              -- detects memory corrections or Wiki revision drift
    PRIMARY KEY (summary_id, source_kind, source_id)
);

CREATE INDEX idx_summary_sources_lookup
    ON summary_sources(source_kind, source_id);
```

### Three core invariants

1. **Union provenance on incremental compaction**: when an older summary `S1` is merged with new turns `turns[k..n]` into `S2`, set `S2.parent_summary_id = S1.id` and record in `summary_sources` the union of `S1`'s sources plus all newly covered turns and references.
2. **Same-transaction cascade on forget/delete/update**: inside the same SQLite transaction that records `memory_suppressions`, deletes raw material or corrects a memory, look up matching `summary_id` rows via `idx_summary_sources_lookup` and recursively include descendant summaries:
   - On forgetting a memory or deleting a source: set `status = 'purged'` and `body = ''`. Combined with `PRAGMA secure_delete=ON` in [storage.rs](../../crates/agent-core/src/storage.rs), this zeroes out the summary body on disk pages.
   - On correcting a memory or updating a Wiki page: set `status = 'stale'` and `invalidation_reason = 'source_updated'`.
3. **Lazy rebuild on resume**: context assembly reads only `status = 'active'` summaries. For `stale` / `purged` spans, fetch raw turns, filter them through `outbound.rs` `memory_suppressions`, and regenerate a summary only if the filtered history still exceeds the budget (sending the new summary request through `SecurityGate`).

## Memory graph proposal (V0.7)

Given a local single-file SQLite store, personal scale (hundreds to tens of thousands of nodes) and strict forgetting requirements:

| Option | Trade-offs and risks | Decision |
| --- | --- | --- |
| Separate graph DB (Neo4j / SurrealDB / Kuzu) | Larger binary and cross-DB transactions; forgetting must clean SQLite and the graph store in lockstep, risking inconsistency and bypassing `secure_delete` | Rejected |
| Heavy GraphRAG (LLM triple extraction + community summaries) | High token cost and noise; community summaries are hard to invalidate precisely when a source is forgotten, blurring facts and suggestions | Rejected |
| SQLite `knowledge_edges` table + `WITH RECURSIVE` | Zero new dependencies, single-transaction cascade deletes, millisecond 1–2 hop queries; no global graph algorithms, which a personal assistant does not need | **Adopted** |

Design constraints:

- **Reuse existing nodes**: do not duplicate node tables; keep 4 node kinds: `memory`, `wiki`, `material`, `source`.
- **Edge table and relations**: add `knowledge_edges(id, scope_id, src_kind, src_id, dst_kind, dst_id, relation, origin, evidence_id, status, created_at)` with 6 relation types: `evidenced_by`, `links_to`, `relates_to`, `depends_on`, `supersedes`, `conflicts_with`.
- **Layered generation**:
  - Deterministic edges are created automatically at zero model cost from `memory_evidence`, Wiki `[[wikilinks]]` backlinks, correction version chains and co-occurrence.
  - Model-suggested edges are generated on demand during Wiki organization or chat distillation, marked `origin = 'suggested'`, and routed through the existing confirm/reject/undo flow.
- **Retrieval and forgetting**: after FTS5 trigram recall (and optional local vector search later), expand seed nodes by 1 hop via `WITH RECURSIVE` over `knowledge_edges` to pull related decisions, open questions and conflicts. Deleting or forgetting a source removes incident edges in the same transaction by node or `evidence_id`.
- **UI scope**: display only a 1–2 hop local subgraph centered on the active memory or Wiki page (capped at 15–20 nodes), avoiding full-vault graph clutter.

## Module change map

| Module | Action | Notes |
| --- | --- | --- |
| `crates/agent-core/src/memory/` (including [outbound.rs](../../crates/agent-core/src/memory/service/outbound.rs) and `memory_suppressions`) | Keep and extend | Reuse suppression, version checks and provenance; add `005_runtime_compaction.sql` and cascade invalidation hooks |
| `crates/agent-core/src/storage.rs` | Refactor (V0.5) | Move inline outer-table DDL into append-only additive SQL migrations |
| `crates/agent-core/src/context/` (including [budget.rs](../../crates/agent-core/src/context/budget.rs)) | Keep | Retain isolation between user materials and the `system` prompt |
| `apps/desktop/native/src/harness.rs` | Refactor (V0.6) | Upgrade the single-shot `Prepared` state machine to host multi-step streaming `Run`s from `crates/agent-runtime` |
| `crates/agent-runtime` | Add (V0.6) | Tokio loop, middleware stack, `SecurityGate`, compaction logic and `rig-core` adapter |
| `apps/mcp-server` | Keep | Stay synchronous with explicit sharing; optionally grow CLI subcommands later |
| `packages/agent-runtime/pi/` (including [piRuntime.ts](../../packages/agent-runtime/pi/piRuntime.ts)) | Remove after acceptance (V0.6) | Drop `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai`, leaving event subscription and UI state on the frontend |

## Staged milestones and risks

| Milestone | Scope | Acceptance target |
| --- | --- | --- |
| **V0.5** | Finish release items in [PROGRESS.md](PROGRESS.md); pick an open-source license; unify [storage.rs](../../crates/agent-core/src/storage.rs) under append-only SQL migrations; verify `apps/mcp-server` with external clients | Existing DBs migrate cleanly; V0.5 release checklist and live MCP checks pass |
| **V0.6 · M0** | Land `005_runtime_compaction.sql`, cascade invalidation and the `SecurityGate` contract in `crates/agent-core` | Pass all three hard automated tests below first |
| **V0.6 · M1** | Add `crates/agent-runtime` (Option D) and refactor [harness.rs](../../apps/desktop/native/src/harness.rs); only run the 2-day Tauri spike if revisiting Option C | End-to-end pass for 100-turn auto-compaction, bulk PDF background Wiki organization, and closing/reopening the workbench mid-task |
| **V0.7** | Ship `knowledge_edges` and 1–2 hop local subgraphs; revisit light reminders, lightweight desktop perception and external delegation | Same-transaction edge cleanup on forget and no ghost nodes in local subgraphs |

Key risks and mitigations:

- **Extra cloud egress from auto-compaction**: route `CompactionSummary` through `SecurityGate` and support preferring a local Ollama model for summaries so long histories are not silently sent to cloud providers.
- **Latency on lazy rebuild after forgetting**: skip immediate re-summarization when filtered raw history fits inside the budget; when rebuild is required, switch the companion pose to `working` with a subtle notice.
- **Schema compatibility for existing installs**: allow only new numbered SQL files with additive changes so future upgrades never wipe user workspaces.

### M0 hard automated acceptance tests

1. **Forget after single compaction**: seed a memory with a unique marker → compact into `S1` → forget the memory → assert `S1.status == 'purged'` and `S1.body == ""` → assert the next outbound model request excludes the marker.
2. **Forget after chained incremental compaction**: merge `S1` into `S2` and then forget the original memory → assert both `S1` and `S2` are invalidated and purged so the marker cannot resurface through `S2`.
3. **Approval re-check on compaction and new tool sources**: under a cloud profile, verify that triggering compaction or retrieving new material via a tool causes `SecurityGate` to return `RequireUserApproval` and blocks dispatch until approved.
