# Agent runtime and memory graph proposal

[简体中文](../zh-CN/RUNTIME.md) · [Overview](../../README.md) · [Architecture proposal](ARCHITECTURE.md) · [MVP scope](MVP.md)

> Status (`e31934c`) · Initial `crates/agent-runtime` scaffolding, `SecurityGate`, and [005_runtime_compaction.sql](../../crates/agent-core/src/migrations/005_runtime_compaction.sql) (followed by [006_event_note.sql](../../crates/agent-core/src/migrations/006_event_note.sql)) are already in the repository. Desktop chat still runs a single-shot path with `DesktopSecurityGate` denying tool execution and passing an empty `active_sources` list. The multi-step runtime, autonomous retrieval, and shared semantic layer described below are proposals. See [Memory, living Wiki and autonomous retrieval](MEMORY_ARCHITECTURE.md) for extraction, Wiki maintenance, and evaluation details.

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
| SQLite migrations | Unified append-only SQL migrations | Borrowing the layering approach from `fastrepl/anarlog`, the numbered migration sequence under [crates/agent-core/src/migrations](../../crates/agent-core/src/migrations) already carries `000_base.sql` through [006_event_note.sql](../../crates/agent-core/src/migrations/006_event_note.sql); keep all future schema changes additive-only |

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
    CompactionSummary,  // Compaction summaries are also subject to outbound audit
    RetrievalPlanning,  // Distinct purpose/source snapshot; never reuses chat/extraction grants
    WikiMaintenance,    // Distinct purpose/source snapshot for diagnosis or diff drafting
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

- [Guard](../../crates/agent-core/src/memory/service/outbound.rs) checks the active chat, scope and versions. Bind the configured destination once per run. Newly retrieved evidence and compaction require fresh source checks without a user prompt. Deny unconfigured destinations.
- Declare the purpose and source snapshot for planning and Wiki maintenance. Keep extraction tied to successful turns. Model trust never grants MCP access or write permissions.
- Preserve the isolation rule in [budget.rs](../../crates/agent-core/src/context/budget.rs): user materials, memories, Wiki excerpts and tool outputs stay in `user` / tool messages and are never interpolated into the `system` role.

### Read-only autonomous retrieval session (proposal)

Rather than overloading the overflow-retry loop in [runner.rs](../../crates/agent-runtime/src/runner.rs) or enabling unrestricted tools on `DesktopSecurityGate`, `crates/agent-runtime` will host a separate **read-only retrieval session** with narrow host-validated operations (`search`, `read`, `expand_turn`, `resolve_entity`, `follow`, `timeline`):

- **Per-turn short refs**: The host issues opaque short IDs bound to space, scope, purpose, and content version; models cannot pass SQL, file paths, or cross-space IDs.
- **Two-step rollout**: Step 1 runs deterministic host-controlled multi-source lookup (zero planner model calls). Step 2 adds an optional constrained **local-model planner**, falling back to Step 1 on unavailability, invalid output, or timeout. Cloud retrieval planning is excluded from v1.
- **Planner snapshots** carry short handles, evidence excerpts and structured results from reads, turn windows, entity resolution, relation traversal and timelines. Each call charges the serialized handles, evidence and observations against the cumulative 8 KiB budget, including repeated content. A complete read replaces a covered search excerpt. Validate auto-Wiki entries against the live page key and digest of summary, quote and overview before reuse. A revoked reference stops the run and clears cached answer text.
- **Trial budgets and stop conditions** *(proposed starting values)*: Max **2 planning steps**, **6 local read ops**, **2 semantic relation hops**, **8 KiB cumulative planner excerpts**, and **8s active retrieval time** (paused during approval waits). Stop immediately on sufficient evidence, 2 consecutive no-progress steps, duplicate normalized ops on the same version, ambiguity, timeout, revocation, or cancellation.
- **Read/write separation**: Retrieval sessions carry zero write, edit, or delete permissions and return an evidence ledger (`found`, `read`, `sent`, `cited`) alongside the final authorized references. See [MEMORY_ARCHITECTURE.md](MEMORY_ARCHITECTURE.md#l4-constrained-agent-autonomous-retrieval) for full rules.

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

Already landed as an append-only migration in [005_runtime_compaction.sql](../../crates/agent-core/src/migrations/005_runtime_compaction.sql) (followed by [006_event_note.sql](../../crates/agent-core/src/migrations/006_event_note.sql)):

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

## Shared semantic and temporal relation layer (proposal)

Given a local single-file SQLite store, personal scale (hundreds to tens of thousands of nodes), zero new mandatory dependencies in Phases 0–4, and strict forgetting requirements:

| Option | Trade-offs and risks | Decision |
| --- | --- | --- |
| Separate graph DB (Neo4j / SurrealDB / Kuzu) | Larger binary and cross-DB transactions; forgetting must clean SQLite and the graph store in lockstep, risking inconsistency and bypassing `secure_delete` | Rejected |
| Heavy GraphRAG (LLM triple extraction + community summaries) | High token cost and noise; community summaries are hard to invalidate precisely when a source is forgotten, blurring facts and suggestions | Rejected |
| Dedicated vector DB (Qdrant / Milvus) / mandatory embeddings | Extra runtime complexity and upfront cost; Wiki-first + agentic FTS retrieval should be evaluated first | Deferred (optional `sqlite-vec` + local embeddings in Phase 5) |
| SQLite shared semantic tables + `knowledge_edges` + `WITH RECURSIVE` | Zero new dependencies, single-transaction cascade deletes, millisecond 1–2 hop queries; matches personal scale | **Adopted** |

Design constraints (aligned with [MEMORY_ARCHITECTURE.md](MEMORY_ARCHITECTURE.md)):

- **Reuse existing nodes and add staged semantic tables**: Keep core node kinds (`memory`, `wiki`, `material`, `source`) and layer additive tables for `claim_details`, `entities` / `mentions` (separating concept, product model, and personal instance), rebuildable `topics` / `topic_members`, typed `memory_links` / `knowledge_edges`, and acyclic `Derivation` reverse dependencies.
- **Edge table and relations**: `knowledge_edges(id, scope_id, src_kind, src_id, dst_kind, dst_id, relation, origin, evidence_id, status, created_at)` covering `evidenced_by`, `links_to`, `relates_to`, `depends_on`, `supersedes`, and `conflicts_with`.
- **Root-evidence deduplication and layered generation**: Deterministic edges come automatically from `memory_evidence`, Wiki `[[wikilinks]]`, correction chains, and co-occurrence. Model-suggested edges are marked `origin = 'suggested'` and go through confirm/reject/undo. Derived chains (`source → auto summary → reply`) count as one root source, never multiple independent votes.
- **Retrieval, invalidation, and forgetting**: After FTS5/exact-ID recall (and optional Phase 5 local vectors), expand seeds by 1–2 hops via `WITH RECURSIVE`. Forgetting, deleting, withdrawing, or correcting a source updates `Derivation` dependents and deletes incident edges in the same transaction.
- **UI scope**: Display only a 1–2 hop local subgraph centered on the active memory or Wiki page (capped at 15–20 nodes), avoiding full-vault graph clutter.

## Module change map

| Module | Action | Notes |
| --- | --- | --- |
| `crates/agent-core/src/memory/` (including [outbound.rs](../../crates/agent-core/src/memory/service/outbound.rs) and `memory_suppressions`) | Keep and extend | Reuse suppression, version checks and provenance; add claim/semantic tables, `Derivation` invalidation, and rebuildable turn index |
| `crates/agent-core/src/migrations/` (currently `000_base.sql`–`006_event_note.sql`) | Keep additive-only | `005_runtime_compaction.sql` and `006_event_note.sql` already landed; all future schema changes remain additive SQL files |
| `crates/agent-core/src/context/` (including [budget.rs](../../crates/agent-core/src/context/budget.rs) and [gate.rs](../../crates/agent-core/src/context/gate.rs)) | Keep and extend | Retain `system` isolation; add distinct call purposes for `RetrievalPlanning` and `WikiMaintenance` |
| `apps/desktop/native/src/harness.rs` | Refactor | Upgrade the single-shot `Prepared` state machine (currently passing empty `active_sources`) to host multi-step streaming `Run`s and read-only retrieval sessions |
| `crates/agent-runtime` | Extend | Scaffolding, middleware, `SecurityGate`, and compaction exist; add read-only autonomous retrieval session, budget/stop controls, and optional local planner |
| `apps/mcp-server` | Keep | Stay synchronous with explicit sharing; optionally grow CLI subcommands later |
| `packages/agent-runtime/pi/` (including [piRuntime.ts](../../packages/agent-runtime/pi/piRuntime.ts)) | Retire after acceptance | Drop `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai`, leaving event subscription and UI state on the frontend |

## Staged milestones and risks

Aligned with the v4 Phases 0–5 roadmap in [MEMORY_ARCHITECTURE.md](MEMORY_ARCHITECTURE.md#4-staged-implementation-roadmap):

| Milestone | Scope | Acceptance target |
| --- | --- | --- |
| **Phase 0** | Fix deterministic defects (false regex writes, weekend anchor, unified 240 Unicode scalar note limit); freeze locator/scope/withdrawal rules; close V0.5 release items in [PROGRESS.md](PROGRESS.md) | Ordinary chat never intercepted; existing DBs migrate cleanly; live MCP checks pass |
| **Phase 1** | Unified read-only evidence path across Memory, Wiki, authorized turns, and original passages with synchronous invalidation | Zero new cloud calls; honest unknown rationale; immediate withdrawal propagation |
| **Phase 2** | Constrained read-only retrieval session in `crates/agent-runtime` (per-turn index, 6 read ops, evidence ledger, trial budgets, optional local planner) + M0 compaction/forgetting tests below | Simple turns add zero model calls; timeout/cancel/revocation halt cleanly; compaction M0 tests pass |
| **Phase 3** | Shared semantic layer (`entities`/`mentions`, `topics`, `knowledge_edges`, `Derivation` root-evidence dedup) and stable `page_id` | Homonyms and concept/model/instance stay separated; same-transaction edge cleanup on forget |
| **Phase 4A & 4B** | Unified Memory extraction (`claim` + trip adapter) and continuous Wiki maintenance (omission diagnosis, diff drafts, manual-edit protection) | Zero regex hijacking; catches omitted conditions; rejects stale base-version overwrites |
| **Phase 5** | On-demand enhancements (cloud planning, derived observations, optional `sqlite-vec` / local embeddings, ranking tuning) | Adopted only when controlled ablations prove concrete recall gaps |

Key risks and mitigations:

- **Extra cloud egress from auto-compaction**: route `CompactionSummary` through `SecurityGate` and support preferring a local Ollama model for summaries so long histories are not silently sent to cloud providers.
- **Latency on lazy rebuild after forgetting**: skip immediate re-summarization when filtered raw history fits inside the budget; when rebuild is required, switch the companion pose to `working` with a subtle notice.
- **Schema compatibility for existing installs**: allow only new numbered SQL files with additive changes so future upgrades never wipe user workspaces.

### M0 hard automated acceptance tests

1. **Forget after single compaction**: seed a memory with a unique marker → compact into `S1` → forget the memory → assert `S1.status == 'purged'` and `S1.body == ""` → assert the next outbound model request excludes the marker.
2. **Forget after chained incremental compaction**: merge `S1` into `S2` and then forget the original memory → assert both `S1` and `S2` are invalidated and purged so the marker cannot resurface through `S2`.
3. **Model trust**. Verify compaction and new evidence proceed for the configured destination. Reject a changed destination, cross-scope sources and withdrawn evidence.
