# Pudding development progress

[简体中文](../zh-CN/PROGRESS.md) · [Overview](../../README.md) · [MVP acceptance](MVP.md) · [Product decisions](PRODUCT.md) · [Memory & Wiki architecture](MEMORY_ARCHITECTURE.md)

**2026-12-21 · macOS V0.3.0 · Main snapshot `e31934c`**

**On main.** Both Phase 2 (`7428978` — unified chat entry, per-turn no-record mode, separated turn context with version and forget checks) and Phase 3 (`e31934c` — default list filters `all`/`ongoing`/`pending`/`recent` and keyboard navigation, visible change timeline `before` → `after`, relative trip rescheduling `M03`, one-off trip exceptions `M04`, facet-based conflict protection with explicit `replace` acceptance & undo `M05`, and zero-leak forget with history redaction across restart `M07`) are merged on `main`, alongside the global model-extraction toggle (`228c48a`) and space-grouped pending review. See [architecture](ARCHITECTURE.md).

**Architecture review (v4 proposal).** Four verified PR #9 review issues (false trip rescheduling on questions/negations, weekend anchor calculation bug, ordinary chat intercepted as trip plan updates, and a 240 Unicode scalar vs. 480-byte note limit mismatch) confirmed the need to stop patching pre-reply natural-language regexes and move toward the unified v4 architecture in [MEMORY_ARCHITECTURE.md](MEMORY_ARCHITECTURE.md): zero new mandatory dependencies in Phases 0–4 (Rust + SQLite + FTS5 + LLM), Wiki-first living maintenance, constrained read-only Agent autonomous retrieval, and target-driven multi-scenario / 90-day evaluation (cancelling full accuracy benchmarking of the legacy regex prototype).

**Development branch.** `56a921a` adds tasks, facts, procedures and a local synthetic data tool alongside decisions, events and preferences. These changes are outside the snapshot above. Verify type support separately from extraction quality in real conversations.

**Next.** Complete desktop manual acceptance (`C01–C02`, `M02–M08`) and live cloud provider verification, then execute v4 Phase 0 (fix deterministic defects and freeze locator/scope/withdrawal rules) and Phase 1 (unified read-only evidence path). The P1 one-hop memory map remains pending.

**V0.4’s third increment adds scoped `Pudding/` Markdown writes, multi-turn chat distillation, and Wiki conflict diff recovery.** The bundle still reports V0.3.0. With an Obsidian vault mounted, users can explicitly sync local Wiki pages into the isolated `Pudding/` subfolder without touching external originals; externally edited files are skipped on conflict, and unmodified exports can be undone in one click. Chats can be distilled across turns into structured notes (preserving provenance and separating facts from replies) and queued into the local Wiki. Concurrent Wiki edits now show a line diff against the latest version for safe rebasing.

Try recording “We chose SQLite for Atlas” and “Open issue: Atlas export format” in separate turns. In a new chat ask “Why did we choose SQLite for Project Atlas?” then “What open issues remain?” Check Turn context for user statements and linked read-only copies. A choice alone does not establish its rationale.

## Current capabilities and gaps

| Area | Implemented | Remaining work or verification |
| --- | --- | --- |
| Desktop and character | Drag, hide and restore the companion, open quick chat and the unified chat window. Enlarging quick chat past 720 px shows the sidebar. Smaller windows use a drawer. Six SVG poses exist. Trips, model runs, saving and indexing trigger pose changes | Connect study mode and verify pose priority, reduced motion and text labels |
| Chat and models | The WebView starts turns and retrieves local context. Rust checks requests and handles streaming. Separate chats and drafts survive restarts. Failed requests can be retried | Ollama has been tested. Live inference with OpenAI, DeepSeek and custom endpoints remains unverified |
| Permissions and data | One action sends ordinary messages and manual references. Optional cloud lookup requires inline review only for matches. Keys are reused per provider and URL, with Keychain and session-only modes | The workspace database has no separate encryption and personal notes are plain text. Observation, delegation and external writes still need separate permissions |
| Memory and links | M1.1 supports scoped decisions, events and preferences, change timeline (`before` → `after`), conflict review, rescheduling, undo, and zero-leak forget (SQLite schema v6). One trip per space | Replace pre-reply regex auto-writes with unified semantic extraction (`claim` + trip adapter), dynamic entities/topics, and root-evidence deduplication ([MEMORY_ARCHITECTURE.md](MEMORY_ARCHITECTURE.md)) |
| Personal notes | Create, append or distill multi-turn chats (separating recorded decisions/events from replies) into Markdown, preview, compare edits, search, trace sources, save a copy on conflict and add saved notes to the local Wiki | Longer cross-session project synthesis via local models |
| Read-only sources | Import Markdown, TXT, PDF, PNG and JPEG as read-only copies with deduplication, text extraction and OCR. Connect a read-only Obsidian folder, refresh, index individual notes, write Wiki exports into an isolated `Pudding/` subfolder with conflict/undo protection, or disconnect | External Agent session imports |
| Local Wiki | Ollama organizes topics, merges matching titles and synthesizes across sources. Browse the directory, backlinks and local topic graph, inspect edit history, resolve concurrent edit conflicts with line diffs, undo indexing and export `[[wikilinks]]` Markdown to `Pudding/` | Stable `page_id`, omission diagnosis, incremental diff drafts, and manual-edit-safe continuous maintenance (v4 Phase 4B); `Pudding/` sync stays explicit |
| Retrieval | Direct recall shows up to 5 entries. Automatic model context can include 1 trip, 2 memories and 2 Wiki excerpts. Manual selection, opt-out and revalidation at approval | Add rebuildable per-turn conversation index, 6 read-only ops, evidence ledger, and optional local planner (v4 Phases 1–2); optional local vector search gated on Phase 5 ablations |
| Local MCP (`pudding-mcp`) | Bundled stdio server with per-project grants, presets for Codex, Claude Code, and Cursor plus copyable stdio config for other MCP-compatible Agent Harnesses, explicit item sharing for confirmed memories and indexed docs (excluding device-only & mounted folders), `recall_wiki` / `fetch_memory` / `store_memory` (lands in Pending), hashed tokens, and instant revoke | End-to-end live client configuration writes and calls in Codex, Claude Code, Cursor, and other Agent Harnesses |
| Languages | Simplified Chinese and English interfaces | Run core flows in both languages and verify that switching preserves memories, sources, notes and citations |

## Suggested development order

Versions are provisional. Track merge, automated checks and desktop validation separately against [MVP acceptance](MVP.md). See the verification record below for existing Wiki, Obsidian and MCP work.

| Stage | Goal | Focus and suggested demo |
| --- | --- | --- |
| V0.3.x · Done on `main` | Memory & entry baseline | Unified chat entry (`7428978`) and Phase 3 timeline, exceptions, conflict review, and zero-leak forget (`e31934c`). Desktop manual acceptance (`C01–C02`, `M02–M08`) and live OpenAI/DeepSeek/custom tests remain pending |
| v4 Phase 0 | Protect invariants | Fix deterministic defects (false regex writes, weekend anchor, 240 Unicode scalar note limit); freeze locator, scope, and withdrawal rules |
| v4 Phase 1 | Unified read-only evidence | Connect Memory, Wiki, authorized chat turns, and original passages in personal space with synchronous withdrawal invalidation (zero new cloud calls) |
| v4 Phase 2 | Constrained autonomous retrieval | Rebuildable per-turn index, 6 read-only ops, evidence ledger, stop/budget controls, optional local planner, and compaction M0 tests |
| v4 Phase 3 | Dynamic semantic layer | Stable `page_id`, entities/aliases/disambiguation (concept/model/instance), rebuildable topics, `knowledge_edges`, and root-evidence deduplication |
| v4 Phase 4A & 4B | Memory writes & living Wiki | Unified `claim` extraction + trip view adapter; incremental Wiki omission/conflict diagnosis, diff drafts, and manual-edit protection |
| V0.5 | Low-friction capture loop + open-source release | **Phase 1**: Safe URL web capture & archiving, quick-chat drag-and-drop capture, `study` pose integration and 6-pose priority; **Phase 2**: One-click removable 30-second sample pack, bilingual EN/ZH verification, reduced motion and standalone `.dmg` installer; **Phase 3**: 15-second demo GIF, polished bilingual README with architecture notes and GitHub Release |
| v4 Phase 5 & V0.6+ (gated / deferred) | Optional enhancements & expansion | Gate local vector search (`sqlite-vec` / local embeddings), derived observations, and cloud retrieval planning on Phase 5 ablations. Defer macOS desktop awareness, *outbound* external Agent task delegation (Pudding delegating tasks to Codex; distinct from the implemented local `pudding-mcp` server), memory-driven reminders, and global memory map |

See the [MVP plan](MVP.md) for further deferred work, including browser clipping, broader tool orchestration and multi-device sync.

## Verification record

**2026-12-18 · M2** · The macOS debug bundle contains a standalone stdio server. Project grants, item sharing, suggestions, undo and client configuration are implemented. The Python MCP SDK verified the handshake and rejection without authorization. Actual configuration writes and end-to-end calls in Codex, Claude Code and Cursor remain unverified.

**2026-12-18 · M1.2** · Desktop Memory groups matching memories and original passages. SQLite schema 3 backfills existing text sources and linked Wiki revisions. The local index uses FTS5 trigram search, a bounded scan for short queries and Unicode character offsets. The desktop can extract text from PDFs and images without a model. Automatic chat context is unchanged. Real PDF page alignment, OCR accuracy and large-library performance still need desktop evaluation.

**M1.1 project isolation** · Deleting the current chat keeps the user in the same space. Frontend tests cover switching away and back during a draft save, retrying a failed save without forgetting memories, and typing during a memory refresh. A temporary SQLite test checks that personal memories, original turns and drafts survive project chat deletion and restart. These scenarios still need desktop UI verification.

### Earlier checks

2026-12-17 · V0.3.0 working tree. See the [overview](../../README.md) for launch and per-provider acceptance steps.

| Batch | Verification |
| --- | --- |
| 1 · Persistence | Legacy and current workspace reads, year rollover, individual rescheduling and forgetting, original turns retained after reopening a temporary SQLite database |
| 2 · List and retrieval | Browser demo search and source jumps in both languages, rescheduling and forgetting in Chinese, narrow window in English |
| 3 · Models and approvals | Mock approval and streaming callbacks for OpenAI, DeepSeek and custom endpoints, without live cloud keys. Rescheduling or forgetting invalidates an outstanding preview |

- `vitest` passed 65 tests (adding multi-turn distillation and `Pudding/` export/undo tests). `cargo test --manifest-path src-tauri/Cargo.toml` passed 27 tests (adding `Pudding/` writes, external-edit conflict protection, symlink rejection and undo tests).
- `tsc --noEmit && vite build` passed type checks and compilation. The main JS bundle was about 641 kB, above the 500 kB warning threshold.
- `pnpm tauri build --debug --bundles app` produced the V0.3.0 debug bundle. Full manual acceptance in the standalone app remains pending.
- `cargo test --manifest-path src-tauri/Cargo.toml harness::tests::local_ -- --ignored --test-threads=1` passed 2 live Ollama tests covering multi-turn streaming and combined trip, project decision and Wiki references.
- Local Wiki compilation returned `wikiModel` on the first run. A separate retry with `cargo test --manifest-path src-tauri/Cargo.toml local_wiki -- --ignored` passed in about 102 seconds. The initial cause remains unconfirmed.
- `cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings` passed.
- Temporary vault tests covered original preservation, restart, directory replacement, rollback and disconnect. Both languages used simulated folders for interface tests. The native picker has not been tested against a real vault. Of the 3 optional Ollama tests, only Wiki compilation was skipped in this run.
- Simulated English narrow and Chinese wide windows verified read-only preview, missing sources and Escape. New generated citations store local source IDs. Edited pages show a version. Older turns do not gain inferred links. Prompt guidance on conflicting claims still needs broader evaluation.
