# Pudding

[简体中文](README.zh-CN.md)

**A local-first AI memory & living Markdown Wiki for macOS — auditable, reversible, and never touches your original files.**

Work on the same project gets scattered across dozens of AI chats, PDFs, web links, and screenshots. Two weeks later, recovering a decision means digging through dead threads. Pudding turns those inputs into a traceable local Wiki and cross-session memory, paired with a quiet desktop companion that reflects your current state without stealing focus—no Obsidian or external note app required.

## Who is Pudding for?

Built around recurring pain points across developer, PKM, and AI companion communities (Reddit, Hacker News, OpenAI Community, V2EX, LINUX DO, Zhihu, SSPai, and Xiaohongshu):

| Audience | Common pain point | How Pudding responds |
| --- | --- | --- |
| **Heavy AI users** | Black-box background summaries blur exact rules into vague mush; one-off questions pollute long-term preferences; old and new rules coexist and flip-flop; you can't tell *why* the model mentioned something. | Message provenance, **Turn context** separating what actually went to the model from local-only hits, a `before` → `after` timeline separating exceptions from lasting preferences, a per-turn **Don't record** switch, and locked user-confirmed entries. |
| **Knowledge workers** | Bookmarks, screenshots, and PDFs turn into a "read-it-never" graveyard where search only works if you remember saving it—or auto-tags and unverified summaries mix hallucinations with originals. | Originals stay **strictly read-only**; Pudding distills materials and chats into a traceable local **living Wiki** with line-by-line diffs and one-click **Undo indexing**, surfacing relevant passages back inside future chats. |
| **Developers & builders** | Switching between cloud models or local inference resets project context; cloud-only tools bring lock-in and shutdown/privacy anxiety; yet hand-maintaining memory files or multi-tool PKM workflows feels like a second job. | **Local-first SQLite + plain Markdown + BYOK / Ollama** across models, low-friction automatic capture with quiet notices, and a local **MCP server (`pudding-mcp`)** with explicit per-project sharing for Codex, Claude Code, and Cursor. |
| **Multi-project thinkers** | Global knowledge graphs turn into unreadable "hairballs" after a few hundred nodes, while flat note dumps lose *why* a choice was made, which environment it applies to, or what remains open. | Searchable lists and tight **1-hop local context** come first, spaces isolate personal vs. project work, and the v4 design adds dynamic entities/topics plus bounded multi-source retrieval that states unknown rationale honestly. |
| **Users who value calm** | Proactive daily AI digests quickly become noisy feeds with a creepy "watched" feel, and heavy OS permissions on day one break trust. | Activity observation starts **off**, no daily briefings are pushed, New Chat shows at most one dismissible unfinished item, and 6 quiet desktop poses reflect real Agent states (`Esc` dismisses without stealing focus). |

## Core principles

- **Read-only sources, independent living Wiki** — Dropped files, web archives, and screenshots stay deduplicated read-only copies; Pudding writes only to its own local Wiki (or opt-in isolated `Pudding/` export).
- **Evidence-grounded & epistemically honest** — Every entry links back to its exact message or span with reversible edits; when decision rationale is unrecorded, Pudding says so instead of guessing from manuals.
- **LLM understands, deterministic Rust enforces** *(v4 direction)* — Models extract structured candidates and plan bounded read-only lookups; deterministic Rust owns validation, dates/time zones, scope isolation, outbound approvals, transactions, undo, and zero-leak forgetting.
- **Explicit, tiered outbound control** — Send once for ordinary chat and manual references; cloud automatic retrieval and cloud Wiki indexing stay separately controlled with inline or per-document confirmation.
- **Calm, native macOS footprint** — Tauri, Rust, SQLite, and FTS5 ([Rust Agent Runtime](crates/agent-runtime/src/runner.rs), no Node/Bun sidecar, no Python runtime, no external graph or vector server).

## Architecture at a glance

```mermaid
flowchart TD
    S["Chats, PDFs, Markdown, web archives, screenshots"] --> L0["L0 · Raw Evidence\n(immutable turns, read-only sources, snapshots)"]
    L0 --> L1["L1 · Fact & Claim Memory\n(versioned claims, events, decisions, preferences, states)"]
    L0 --> L2["L2 · Shared Semantic & Temporal Layer\n(entities, dynamic topics, ontology, root-evidence links)"]
    L1 --> L2
    L2 --> L3["L3 · Living Wiki & Maintenance\n(Ingest / Query / Lint, omission checks, diff drafts)"]
    L0 --> L4["L4 · Constrained Agent Retrieval\n(6 read-only ops, evidence ledger, stop & budget gates)"]
    L1 --> L4
    L2 --> L4
    L3 --> L4
    L4 --> R["Grounded answer + versioned citations + unknown items"]
    L4 -. "minimal review clue only" .-> L3
```

| Layer | Role | Core invariant |
| --- | --- | --- |
| **L0 · Raw Evidence** | Original chats (with rebuildable per-turn index), read-only files/PDFs/web archives, vault snapshots | Originals are never modified; auto-retrieval excludes `noRecord`, suppressed, and out-of-scope turns |
| **L1 · Fact & Claim Memory** | Versioned, traceable claims (`claim` alongside compatible `decision`, `event`, `preference`) | Tracks scope, entity, attribute, value, condition/time, and evidence provenance |
| **L2 · Shared Semantic & Temporal** | Entity resolution, dynamic topics, typed relations, and root-evidence dependencies inside SQLite | Read-side alignment without merging write permissions or duplicating bodies |
| **L3 · Living Wiki & Maintenance** | Upfront organization, incremental checks, omission/conflict diagnosis, targeted diff drafts | Manual edits are never overwritten automatically; auto summaries never self-validate |
| **L4 · Constrained Agent Retrieval** | Bounded multi-step read-only lookup with evidence ledger, stop conditions, and trial budgets | Zero write permissions; never equates "not found / timeout / out of scope" with "never happened" |

**Implemented vs. proposed boundary:**

- **Implemented (`V0.3.0` · `e31934c`)**: [Rust Agent Runtime](crates/agent-runtime/src/runner.rs), [local context module](crates/agent-core/src/context.rs), [provider streaming layer](apps/desktop/native/src/providers.rs), a separate Swift helper for local PDFKit/Vision extraction, SQLite schema v6 (`workspace-m1/pudding.sqlite3`), pre-reply local rules plus background LLM extraction, and single-shot chat requests (system prompt, current input, up to 6 recent same-chat exchanges, plus optional 1 trip, up to 2 memories, and 2 Wiki excerpts). Cloud previews for automatic matches expire after 5 minutes. Current document limits: UTF-8 Markdown, TXT, PDF, PNG, or JPEG up to 16 MiB; unlocked PDFs up to 200 pages and 32 chunks.
- **Proposed (`v4`)**: Replacing pre-reply regex auto-writes with unified semantic extraction, adding the shared SQLite semantic layer (dynamic entities/topics, root-evidence deduplication), continuous Wiki maintenance, and constrained read-only Agent retrieval—with **zero new mandatory runtime dependencies in Phases 0–4**. Optional local vector search (`sqlite-vec` + local embeddings) is gated on Phase 5 ablations. See the [memory & Wiki architecture proposal](docs/en/MEMORY_ARCHITECTURE.md) and [runtime proposal](docs/en/RUNTIME.md).

## Current status (`V0.3.0` · macOS prototype)

| Area | Status | Details |
| --- | --- | --- |
| **Desktop Companion & Unified Chat** | Working | Floating companion with 6 SVG poses, menu bar controls, unified chat entry, `Esc` dismiss, `⌘N` new chat, `⌘,` settings. Activity tracking is **off**. |
| **Local Memory & Review** | Prototype · v4 refactor planned | Scoped decisions, events, and preferences with `before` → `after` change timeline, pending duplicate/conflict review, one-off trip exceptions, per-turn no-record mode, and zero-leak forget. Currently driven by local rules + background extraction. |
| **Living Wiki, Notes & Read-only Sources** | Cloud verification pending | Local PDFKit/Vision OCR, `notes/` line-diff review, multi-turn chat distillation, Ollama auto-Wiki, cloud per-document confirmation, and optional read-only Obsidian mount with isolated `Pudding/` export. |
| **Context Retrieval & Outbound Audit** | Working | Ollama defaults to automatic retrieval. Cloud profiles default to manual references with optional inline-reviewed auto-lookup. |
| **Local MCP Server** | Implemented · client live tests pending | Bundled `pudding-mcp` stdio server with per-project authorization and explicit item sharing. |
| **Model Providers** | Partial | **Ollama** (`qwen2.5:7b`) verified end-to-end. OpenAI, DeepSeek, and custom Chat Completions endpoints are wired with local storage and request preview, pending live verification. |

> **Storage & license note:** Local SQLite (`workspace-m1/pudding.sqlite3`), `notes/`, and `credentials.json` (mode `0600`) are currently stored unencrypted in the macOS app data directory. This build starts with an empty workspace and does not import legacy databases. We plan to open source Pudding; a license has not yet been selected.

## Quick start (macOS)

### Prerequisites

- Xcode Command Line Tools
- Stable Rust
- Node.js 22.19+ and `pnpm` 10
- Optional model setup: install [Ollama](https://ollama.com/) and run `ollama pull qwen2.5:7b`, or configure a cloud provider in Settings. **Local demo** works with zero model setup.

### Run & build

```sh
pnpm install --frozen-lockfile
pnpm tauri dev

# Standalone debug .app bundle → target/debug/bundle/macos/Pudding.app
pnpm tauri build --debug --bundles app
```

### Core workflows to try

1. **Capture & Wiki indexing** — Open **Library → Documents** and drop a sample PDF, Markdown file, or screenshot. Ollama indexes automatically; cloud models prompt **Add to Wiki** with file, model, and destination confirmation. Inspect originals via citations or choose **Undo indexing**.
2. **Chat-to-Notes & multi-turn distillation** — Under any reply, choose **Add to notes** (or distill a multi-turn thread), switch to **Changes** to review the line-by-line diff before saving, and use **Turn context** to jump back to cited messages.
3. **Cross-chat memory, correction & forgetting** — Send *“We decided to use SQLite for Atlas. Task: submit the report tomorrow. I prefer short replies.”*, restart, press `⌘N`, and ask *“What did we decide for Atlas?”* Inspect the `before` → `after` timeline, undo an edit, test a one-off exception (*“Train this time”* without overwriting a driving preference), or forget an entry while keeping chats and notes intact.
4. **Project isolation & original passage search** — Create a project scope in **Memory**, attach a passage from an imported document as evidence, and search `SQLite` or `离线` in **Memory → All** to inspect exact character offsets or PDF page numbers (Quick Look). Switching spaces isolates memories, recent chats, and linked documents. Queries under three characters scan up to 2,000 eligible chunks.

## Operational guides

<details>
<summary>Local backups & restore</summary>

Open **Settings → Local backups → Back up now**. Snapshots include saved chats and drafts, memories, captured sources, Wiki history, and Pudding Markdown notes; they exclude provider settings, credentials, and external folder originals.

Choose a date and confirm **Restore and restart**. Pudding normally takes a safety snapshot first and opens a separate copy after restart (`restored-<id>/`, selected by `active-workspace`). If the workspace failed to load, recovery requires separate confirmation and skips the automatic snapshot. Reconnect external folders manually.

Snapshots are unencrypted SQLite files under `backups/` on the same disk as the workspace. Previous workspaces remain on disk; forgetting a memory does not erase older snapshots. Deleting a backup removes only the selected snapshot.

</details>

<details>
<summary>Local MCP server (<code>pudding-mcp</code>)</summary>

The macOS bundle includes `pudding-mcp`. For a standalone build, run `cargo build -p pudding-mcp`. Start the desktop app once to upgrade the workspace; no network listener is required.

1. In **Memory**, select a project. In **Settings → Local MCP connections**, choose Codex, Claude Code, or Cursor and grant read access, suggestion submission, or both. New projects share nothing by default.
2. Choose **Authorize and generate configuration**, then **Write client configuration** or **Copy configuration**, and restart the client. The config holds a plaintext bearer token in `PUDDING_MCP_TOKEN`; keep it out of repositories. The client label identifies the grant, not a verified executable.
3. Explicitly select confirmed memories and indexed documents to share (device-only content and mounted folders are excluded; editing a memory clears its share). External clients may forward search results to their own model.
4. Test `recall_wiki` with `{"query":"SQLite"}` and `store_memory` with `{"op_id":"atlas-1","kind":"decision","body":"Atlas uses SQLite"}` (reuse `op_id` only for retries). Confirm the suggestion in Memory and share it before querying with `fetch_memory`.
5. **Revoke** disables the token on the next call (remove the inactive client entry separately). Restoring a backup clears all grants and shares. Service checks cannot isolate other processes running as the same macOS user.

</details>

<details>
<summary>Read-only Obsidian vault & scoped <code>Pudding/</code> export</summary>

Open **Library → Documents → Connect folder** and select a vault or subfolder. Pudding stores its location and Markdown copies in SQLite. Connecting and refreshing never call a model; index individual notes or undo their contributions from **Documents**.

- Connect one folder at a time and refresh manually. Editing or moving a note withdraws its previous Wiki contributions while unchanged notes keep theirs. Failed reads preserve the last snapshot.
- Includes nonempty UTF-8 `.md` and `.markdown` files only; skips hidden entries, symlinks, multiply linked files, and `Pudding/` subfolders. Limits: **16 MiB/file**, **128 MiB total**, **5,000 notes**.
- Explicit `Pudding/` export writes local Wiki pages into an isolated subfolder without touching external originals, skips externally edited files on conflict, and supports one-click undo for unmodified exports.
- Confirm **Disconnect** to remove connected copies and their Wiki contributions while preserving originals, independent imports, personal notes, and chat history.

</details>

<details>
<summary>Cloud permissions, Wiki indexing & provider acceptance</summary>

- **Ollama (local)**: Automatically indexes dropped files, archived URLs, and notes added to Sources, and can use earlier titles/excerpts for cross-document overviews (preserving completed topics if an overview times out).
- **Cloud per-document confirmation (default)**: Each confirmed request sends indexing instructions, extracted text from that document, and topics from earlier chunks of the same document. Historical titles, excerpts, and cross-document overviews stay local; matching titles merge on the Mac.
- **Cloud automatic indexing (opt-in)**: Under **Settings → Cloud Wiki indexing**, enable **Automatically send new imports**. Editing the model ID or custom base URL resets this setting. Vault mounts/refreshes never trigger indexing.
- **Limits & cancellation**: 32 chunks and 15 minutes per document (up to 2 minutes for local overviews). Cancel queued/running jobs or retry failures in **Documents**. Canceling or undoing cannot retract content already sent to a provider. Archiving a URL still contacts the original website.
- **Global memory extraction**: **Settings → Models → Automatically extract memories across models** starts on (honoring legacy per-service opt-outs). In-flight tasks stay bound to their original model; new replies may share up to 3 recent same-chat user questions while excluding `local_only` scopes and sources from cloud calls. Review possible duplicates, conflicts, and MCP suggestions in **Memory → Pending**.
- **Provider live verification**: Enter secrets only in Settings (stored in plaintext `credentials.json`, mode `0600`; custom base URLs omit `/chat/completions`). For OpenAI, DeepSeek, and custom endpoints: start a fresh chat and verify one-send streaming; manually attach a synthetic memory and confirm it travels with the message; enable **Auto search with review**, verify inline destination/excerpt preview, cancel to preserve draft, or choose **Send without references**.

</details>

<details>
<summary>Checks & tests</summary>

```sh
pnpm test
cargo test --workspace
pnpm build
cargo clippy --workspace -- -D warnings
pnpm arch:check
pnpm arch:test

# Optional live Ollama tests (requires local Ollama + qwen2.5:7b)
cargo test -p pudding local_stream -- --ignored
cargo test -p pudding local_wiki -- --ignored
```

</details>

## Roadmap & evaluation

Work follows the staged **v4 Phases 0–5** plan while closing V0.3/V0.5 desktop acceptance items:

- **Phase 0** — Fix deterministic defects (false regex writes, weekend anchor, unified 240 Unicode scalar note limit) and freeze locator/scope/withdrawal rules.
- **Phase 1–2** — Unify read-only evidence lookup across Memory, Wiki, authorized chats, and original passages; add rebuildable per-turn indexing, 6 read-only ops, evidence ledger, trial budgets, and an optional local planner.
- **Phase 3–4** — Add dynamic entities/topics/relations with root-evidence deduplication, migrate Memory writes to unified `claim` extraction with a trip compatibility adapter, and add continuous Wiki maintenance with manual-edit protection.
- **Phase 5 & evaluation** — Gate optional local vector search (`sqlite-vec` / local embeddings), derived observations, and cloud planning on controlled ablations (`FTS` → `+Wiki` → `+Entities/Relations` → `+Agentic Retrieval` → `+Optional Vectors`). Full accuracy benchmarking of the legacy regex prototype is replaced by **16 synthetic scenario groups (A–P)** and **6 long-term 90-day virtual user trajectories**. See [MEMORY_ARCHITECTURE.md](docs/en/MEMORY_ARCHITECTURE.md), [MVP.md](docs/en/MVP.md), and [PROGRESS.md](docs/en/PROGRESS.md).

## Reading guide

| Question | Document |
| --- | --- |
| What is built and what is next? | [Development progress](docs/en/PROGRESS.md) |
| Which decisions are settled? | [Product direction](docs/en/PRODUCT.md) |
| What should the staged milestones and evaluations prove? | [MVP scope and acceptance](docs/en/MVP.md) |
| How does Pudding handle data, Wiki edits and delegated work? | [Architecture proposal](docs/en/ARCHITECTURE.md) |
| How will dynamic memory, living Wiki maintenance, autonomous retrieval and evaluation evolve? | [Memory & Wiki architecture proposal](docs/en/MEMORY_ARCHITECTURE.md) |
| How will the Rust agent runtime, compaction, read-only retrieval sessions and shared semantic layer evolve? | [Runtime & memory graph proposal](docs/en/RUNTIME.md) |
| How do the companion, unified chat and workspace fit together? | [Interaction design](docs/en/DESIGN.md) |
| Can I chat in Chinese while using an English interface? | [Internationalization](docs/en/I18N.md) |
| How should coding agents work here? | [Working agreements](AGENTS.md) |
