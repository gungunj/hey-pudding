# Client architecture proposal

[简体中文](../zh-CN/ARCHITECTURE.md) · [Overview](../../README.md)

Keep character reactions local. Invoke a model for language understanding or tasks. The client uses macOS, Tauri, Rust, React, TypeScript and SQLite, with ongoing focus on transparent-window focus, dragging, multi-display behavior and idle resource use.

## Client source layout

[main.tsx](../../apps/desktop/web/main.tsx) starts the selected window. Frontend tests live in the top-level [tests](../../tests) directory, grouped by feature area. Run all tests with `pnpm test` or a single feature with `pnpm test tests/agent`. [styles.css](../../apps/desktop/web/app/styles.css) preserves the load order of shared and feature styles.

| Directory | Responsibilities |
| --- | --- |
| [app](../../apps/desktop/web/app) | Window composition, navigation and global styles |
| [agent](../../packages/agent-runtime) | model settings, turn orchestration and local retrieval |
| [chat](../../apps/desktop/web/chat) | Composer, reference selection, conversation state and persistence |
| [knowledge](../../apps/desktop/web/knowledge) | Document import, Wiki index, reader and revisions |
| [memory](../../apps/desktop/web/memory) | Scoped memory list, change timeline, pending review, undo and forgetting |
| [notes](../../apps/desktop/web/notes) | Note editing, comparison and source links |
| [companion](../../apps/desktop/web/companion) | Desktop pet, poses and artwork |
| [shared](../../apps/desktop/web/shared) | Markdown rendering, translations and desktop window access |
| [prototype](../../apps/desktop/web/prototype) | Development-only design preview |

## Implemented chat path

React manages settings, reference traces and streaming display. The [context module](../../crates/agent-core/src/context/budget.rs) selects up to six recent model exchanges without attachments from the current chat, limiting input to 16,000 bytes and input plus references and history to 24,000 bytes. The model cannot use tools, track activity or write memories directly.

The [frontend turn handler](../../packages/agent-runtime/pi/piRuntime.ts) delegates desktop automatic memory and Wiki retrieval to the [Rust harness](../../apps/desktop/native/src/harness.rs) (`RetrievalSession`), which binds the complete reference set into `outbound::Guard`, returns authoritative `sent` metadata for UI audit, and hands streaming to the [Rust runtime](../../crates/agent-runtime/src/runner.rs). `DesktopSecurityGate` checks chat requests against that guard, while browser/non-desktop mode keeps [local retrieval](../../packages/agent-runtime/context/retrieval.ts).

[Memory extraction](../../apps/desktop/native/src/memory_extract.rs) stores a global [toggle](../../apps/desktop/native/src/memory_extract/permission.rs) at `memory-grants/global` outside workspace backups. It defaults to enabled while honoring legacy per-service opt-outs until overridden. Rust binds successful turns to the original model, scope, chat and question. Switching active models preserves in-flight extractions, while rotating or forgetting credentials or turning extraction off cancels pending tasks and clears temporary context. Eligible history covers up to three recent user questions in the same chat across models, within the same scope (no backfill). Turns marked `noRecord` skip local rules, trip writes, model extraction and future history backfill while keeping the chat turn and existing outbound rules unchanged. Extraction prompts include unedited memories from eligible prior turns. Native extraction in one scope deduplicates equal text after case and whitespace normalization across decisions and preferences, or events with identical schedules. Independent evidence is attached. Source and authorization checks run before transmission, retries and writes. Turning extraction off cannot recall data already transmitted.

Memory → Pending collects local rules, model extractions, semantic key conflicts and MCP suggestions per scope. The service filters (`all`, `ongoing`, `pending`, `recent`) before pagination and counts the full queue. In `review` mode, `fetch` allows larger pages (up to 50 items and 32 KiB) and also searches active linked user turn statements while ordinary `recall` remains capped at 5 items and 8 KiB. [Local comparison](../../crates/agent-core/src/memory/service/review.rs) uses domain facets (transport, reply style, language, lodging), boilerplate stripping, CJK bigrams, containment, shared words, negation, numbers and dates to flag possible duplicates and conflicts. Pending candidates stay out of ordinary recall. Users can accept a conflicting change (`replace`), edit and merge, keep both or dismiss the candidate. Resolution checks both versions in one transaction, records `before`/`after` snapshots and source `turn_key` in the timeline, preserves evidence and local-only restrictions and supports undo. Keeping both leaves the unique semantic key with its original owner. One-off exception phrases (e.g. "this time", "这次") are blocked from automatic preference extraction in both rules and `store` and update the active trip's `note` field (SQLite schema v6) instead. MCP suggestions still require user approval.

1. The [Agent](../../crates/agent-core/src/context.rs) assembles [embedded instructions](../../crates/agent-core/prompts/system.md) and ordered exchanges. Automatically matched or manually selected trip and Wiki details enter as data in a user message. The client rechecks the selection before remote transmission.
2. The [harness](../../apps/desktop/native/src/harness.rs) binds one immutable request to the selected destination for up to five minutes. Automatic references and Wiki indexing use the configured model without an approval dialog. The app stores keys in plaintext in a local `credentials.json` file with mode `0600`. Redirects remain disabled.
3. The [provider](../../apps/desktop/native/src/providers.rs) parses SSE incrementally. The UI displays text deltas and commits only nonempty replies with an explicit normal stop. Cancellation or a 120-second timeout stops reception and preserves the draft.

## Implemented local storage and trip memory

[Session persistence](../../apps/desktop/web/chat/workspace.ts) coalesces changes during writes and sends changed drafts, new turns and memory operations. The [Rust store](../../crates/agent-core/src/storage.rs) commits them in one SQLite transaction. Stale revisions cannot overwrite newer data. A read failure starts a temporary session.

The [M1.1 local memory service](../../crates/agent-core/src/memory/service.rs) uses a separate `workspace-m1/pudding.sqlite3`. The main desktop window uses `memory_request` for scope management, fetch, inspection, turn context (`turn_context`), change sync, store, confirmation, rejection, correction, rescheduling, undo and forgetting. `turn_context` checks each sent reference by `id`, `scope_id` and version (`current`, `historical`, `unavailable`, or `forgotten`), never substituting current content for unavailable history or leaking forgotten text/dates, blocks cross-scope non-preference lookups, and classifies turn-linked additions, updates and pending suggestions. Chats belong to a scope. The frontend sends extractions from new turns and explicit changes. Workspace snapshots cannot overwrite memory arrays. Operation IDs protect retries and versions detect concurrent edits. FTS5 and bounded short-term matching return up to five hits and 8 KiB per page. Chat rules parse intent and dates. Rust checks scope, status, evidence and version.

The runtime snapshots reference IDs, scopes and versions when preparing the request. Only explicit markers such as `[[title]]` or `《Wiki title》` count as citations. Extraction notices belong to the selected chat and scope. Each recorded chat write stores its primary `turn_key` in the existing change receipt. Trip confirmations use the validated reply and local edits identify the changed trip in `context.tripChangeId`. The panel skips unlinked writes, including legacy receipts, and never infers a write from the next message. Undo requires the original receipt, an inverse and matching versions. It never falls back to forgetting.

[Evidence](../../crates/agent-core/src/memory/service/origin.rs) links to a turn, a material passage, a Wiki revision or a user action. Losing the final source withdraws the claim. Correction preserves the predecessor and `inspect` walks superseded ancestors to display the newest-first timeline with `before`/`after` diffs, timestamps and sources. Forgetting clears the body, event, index entry, orphaned superseded ancestors and scrubs prior change history payloads (`result='{"redacted":true}'`, `inverse=NULL`) while retaining original chats, independent notes and read-only sources. [Outbound checks](../../crates/agent-core/src/memory/service/outbound.rs) run during preparation and again before sending. Projects do not automatically include Wiki entries from other spaces.

[M1.2 passage indexing](../../crates/agent-core/src/memory/chunks.rs) preserves character ranges and uses FTS5. The [M2 local MCP server](../../apps/mcp-server/src/main.rs) accepts stdio requests. The desktop manages grants and item shares. SQLite stores only token hashes. Each call resolves the active workspace and checks grants and revisions inside one transaction. The memory service records external suggestions as pending with the client label and operation ID.

[Local rules](../../packages/agent-runtime/memory/memory.ts) detect clues only in user messages and retain the chat ID and turn index. Pudding asks about dates in chat. Only a direct reply in the same chat can confirm them. The confirmed dates and time zone control the map. The desktop window reads only the map flag for this feature. Withdrawal, expiry and source deletion clear the trip. General semantic retrieval and multiple events remain proposals.

> **Planned replacement:** Pre-reply local regex auto-writes, snapshot-diff mutation commands, and single-pass extraction are scheduled to be replaced by the unified semantic extraction, validation, and atomic write pipeline described in the [Memory, living Wiki and autonomous retrieval proposal](MEMORY_ARCHITECTURE.md).

## Read-only Obsidian folders

The [vault module](../../apps/desktop/native/src/knowledge/vault.rs) accepts folders only from the native macOS picker. Rust retains the root path and device and directory identity. The UI receives a vault name, relative file names, counts and a revision token. Refresh opens descendants relative to their parent descriptors without following symbolic links. After scanning, one transaction verifies the revision, updates copies and withdraws invalidated contributions and dependent summaries. Disconnect invalidates stale scans. Vault source IDs include directory identity, relative path and content to isolate independent imports.

## Data flow and ownership

```text
Current prototype (e31934c):
Chat → Local retrieval + source validation → Streaming reply → Background memory extraction / Pending review → Theme & desktop pose
Read-only sources (imports / Obsidian mount) + chat distillation → Local Wiki organization & revisions → Optional Pudding/ export
Confirmed memories + indexed docs (explicitly shared per project) → Local MCP server (pudding-mcp) → Codex / Claude Code / Cursor & other Agent Harnesses

Target v4 shared semantic flow (proposal):
L0 Raw evidence (chats, files, web archives, snapshots)
  → L1 Fact & claim memory  ─┐
  → L2 Shared semantic & temporal layer (entities, topics, ontology, root-evidence links)
  → L3 Living Wiki & continuous maintenance (Ingest / Query / Lint, diff drafts)
  → L4 Constrained Agent retrieval (6 read-only ops, evidence ledger, budgets)
  → Grounded answer + versioned citations + unknown items
```

**Division of labor (target):** The LLM proposes structured candidates and plans bounded read-only lookups; deterministic Rust validates schemas, computes dates and time zones, enforces permissions and scope isolation, executes atomic SQLite transactions, and guarantees undo and zero-leak forgetting. Memory, Wiki, and Sources share read-side semantic understanding while keeping independent write permissions and lifecycles.

| Module | Owns | Boundary |
| --- | --- | --- |
| Desktop and main window | Poses, themes, chat flow and background status | Share state. Animations never initiate inference. |
| Observation | Subscribe to allowed sources, filter exclusions before aggregating locally | Off by default. Revocation stops subscriptions and clears pending events. |
| Memory | Source, confirmation, validity and corrections | Clues can prompt confirmation. Expired or withdrawn events cannot restore a theme. |
| Shared semantic layer *(proposal)* | Entities, dynamic topics, typed relations, root-evidence dependencies | Read-side alignment inside SQLite; never merges write permissions or duplicates bodies. |
| Knowledge | Sources, documents, revisions, backlinks and search | Write only in approved folders. Citations resolve to messages or imported excerpts. |
| Agent loop | Select minimal context, check permissions and budgets, call tools and verify results | Treat external content as data. Authorize tool use separately. |
| Adapters | Advertise capabilities and map external task IDs, states and results | Expose unsupported operations. Launch alone cannot establish completion. |

### Target semantic, memory and living Wiki architecture (proposal)

See the [Memory, living Wiki and autonomous retrieval proposal](MEMORY_ARCHITECTURE.md) and the [runtime proposal](RUNTIME.md) for the full design. Key boundaries:

- **Shared contracts in SQLite + FTS5 (zero new mandatory deps in Phases 0–4)**: `SourceRef`, `EvidenceSpan`, `SemanticMention`, `Relation`, `Derivation`, `RetrievalHit`, and `ChangePlan` coordinate Memory, Wiki, and Sources without introducing Neo4j, dedicated vector servers, or external Python runtimes. Optional local vector search (`sqlite-vec` + local embeddings) is deferred to Phase 5 pending ablation evidence.
- **Dynamic domains, entities and topics**: No hardcoded business scenario enums. Distinguishes concepts, product models, and personal instances; keeps entities (identity), topics (rebuildable views), and spaces (permission boundaries) separate; deduplicates root evidence so repeated summaries count once.
- **Constrained read-only Agent retrieval**: Six host-validated read ops (`search`, `read`, `expand_turn`, `resolve_entity`, `follow`, `timeline`) with per-turn short refs, an evidence ledger (`found`/`read`/`sent`/`cited`), stop conditions, and trial budgets (2 planning steps, 6 local read ops, 2 relation hops, 8 KiB planner excerpts, 8s active timeout). Rolled out in two steps: deterministic host lookup first, then an optional local planner.
- **Continuous Wiki maintenance**: Ingest / Query / Lint with incremental checks, source-grounded omission and conflict diagnosis, synchronous invalidation on withdrawal/forgetting, and manual-edit protection (local diff drafts with base-version checks; auto summaries never create personal facts or self-validate).

## When an event ends

Proposed fields include `id`, `kind`, `sourceRef`, `status`, `endsOn` and `timeZone`. User input and authorized clues can both prompt review. Expire at midnight following the last confirmed local day. Recompute the theme at startup, resume and date changes. Corrections or early completion also clear derived prompts.

## Files and safe edits

1. Keep conversations, events, grants, tasks and rebuildable indexes in private app storage. Markdown files hold the canonical text. Read only selected vault scopes. Default writes to an approved `Pudding/` folder. Check resolved paths before writing.
2. Match existing topics first. Store the target, sources, base revision and operation ID with the draft. Preview differences and distinguish suggestions, decisions and conflicts. Discard rejected drafts.
3. Check the file revision at write time. Preserve both versions on conflict and request a merge. Update search and backlinks after success. Deduplicate retries by operation ID. Check the revision again before undoing.
4. Deleted sources show “Source deleted.” Offer to review affected notes. Never recover removed text from a cache. Keep private transcripts out of exports.

## Permissions and failures

Model trust applies to enabled AI tasks within scope. The host checks the destination and source versions before sending. The `local_only` visibility flag still restricts MCP sharing. Observation, external writes and delegation require separate permission. Reading, editing and local search should work offline. Omit raw titles, transcripts and secrets from logs by default.

Tasks move through proposal, approval, execution and review. Bound the loop by time and step count. After a lost connection, report “Outcome unknown” and check the existing job ID before retrying. Only show “Canceled” after confirmation. Test specific integrations and budgets in a prototype.

## Architecture checks

Both languages share the [generated inventory](../architecture-facts.md). Run `pnpm arch:docs` after structural changes, review its diff, then run `pnpm arch:check` and `pnpm arch:test` with a full Git checkout, pnpm dependencies and stable Cargo. The local comparison uses the merge base with `origin/main`. Set `ARCH_BASE` to an explicit commit to override it.

- The inventory lists workspace crates, direct production dependency names, TypeScript modules and imports (including types), file cycles and the desktop command registry. The scanner follows literal imports, re-exports and dynamic imports under the web app and packages. Explicit `import type` and `export type` declarations do not count toward file cycles.
- CI compares the merged tree with the target commit. It rejects new edges participating in file or module cycles, stale inventory, broken relative links here and forbidden transitive production dependencies of agent-core and pudding-mcp on Apple Silicon macOS. Existing cyclic edges may shrink. Inspect added dependencies and command changes in the job summary.
- Review changes to permissions, ownership and behavior against both languages manually. Generated facts cannot establish that prose, authorization or business logic is correct. Keep concurrent tasks in separate worktrees and coordinate shared interfaces before implementation. Rebuild the inventory after resolving conflicts.

For PRs to main, the delivery job checks non-merge commit subjects, the PR title and the four [template](../../.github/pull_request_template.md) sections. To enforce integration checks, require **Architecture Diff**, **Commit and PR checks** and the existing test jobs in the repository rules, with an up-to-date branch or a merge queue. Review governance changes separately. Workflow files alone do not configure repository rules.
