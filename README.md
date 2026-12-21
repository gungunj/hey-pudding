<p align="center">
  <img src="apps/desktop/web/companion/pudding.svg" width="110" alt="Pudding" />
</p>

<h1 align="center">Pudding</h1>

<p align="center">
  <strong>Local-first AI memory & living Markdown Wiki hub for macOS — chat on your desktop or plug straight into Codex, Claude Code, Cursor & other Agent Harnesses via local MCP.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-macOS-1F1B16?style=flat-square" alt="macOS" />
  <img src="https://img.shields.io/badge/stack-Tauri%20%2B%20Rust-C8741E?style=flat-square" alt="Tauri + Rust" />
  <img src="https://img.shields.io/badge/storage-Local%20SQLite-4A6B5D?style=flat-square" alt="Local SQLite" />
  <img src="https://img.shields.io/badge/models-Ollama%20%C2%B7%20OpenAI%20%C2%B7%20DeepSeek-5E544C?style=flat-square" alt="Ollama, OpenAI, DeepSeek" />
  <img src="https://img.shields.io/badge/MCP-Ready-3F5A73?style=flat-square" alt="MCP Ready" />
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="#sound-familiar">Why Pudding</a> ·
  <a href="#see-it-in-action">In Action</a> ·
  <a href="#quick-start-macos">Quick Start</a> ·
  <a href="#under-the-hood">Under the Hood</a> ·
  <a href="#roadmap">Roadmap</a>
</p>

---

Your AI remembers everything—just never the way you meant it. One casual question rewrites your preferences. Old rules fight new ones. Four hundred saved PDFs and bookmarks rot in a folder you never open. Bounce between ChatGPT, Claude, Ollama, Codex, and Cursor, and months of project context vanish overnight.

**Pudding** is a local-first memory & living Wiki hub on your Mac. Use the quiet desktop companion to chat or drop in PDFs, screenshots, and Markdown—and expose explicitly shared project memories and docs over the built-in local MCP server (`pudding-mcp`) straight to **Codex, Claude Code, Cursor, and other Agent Harnesses**. Your originals stay untouched, everything is traceable and reversible, and every AI you use works off the same context.

No cloud account. No Obsidian required (optional read-only mount if you use it). No Docker, Python, or external vector DB.

## Sound familiar?

These aren't hypotheticals—they're the same complaints showing up across Reddit, Hacker News, OpenAI Community, V2EX, LINUX DO, Zhihu, SSPai, and Xiaohongshu:

- **“Why did it remember *that*—and forget what I actually confirmed?”**
  Black-box summaries blur crisp rules into vague mush, one-off questions pollute your profile, and stale preferences keep flip-flopping.
  *Pudding gives you receipts.* Every memory links to the exact message, **Turn context** separates what actually went to the model from local-only matches, a `before → after` timeline separates one-off exceptions (*“train this time”*) from lasting rules, and a **Don’t record** toggle keeps a single turn out of memory.

- **“My bookmarks and AI summaries are just a graveyard of AI slop.”**
  Saving links feels productive until you have to remember what you saved just to search it—or auto-summaries mix hallucinations with the source text.
  *Pudding keeps originals strictly read-only.* PDFs, Markdown, and screenshots stay untouched while Pudding distills takeaways into its own **living local Wiki** with line-by-line diffs and one-click **Undo indexing**.

- **“Switching models wipes my context—but maintaining memory files feels like a second job.”**
  Cloud lock-in hurts, yet hand-curating prompt files and multi-tool sync pipelines quickly turns into chore work.
  *Pudding lives in local SQLite + plain Markdown* with BYOK / Ollama across providers, quiet automatic capture, and a bundled **`pudding-mcp`** server to explicitly share project memories with **Codex, Claude Code, Cursor, and other Agent Harnesses**.

- **“Global knowledge graphs look cool in screenshots, then turn into spaghetti.”**
  Past a few hundred nodes, giant graphs stop helping—while flat lists lose *why* a choice was made or what’s still open.
  *Pudding puts searchable lists and tight 1-hop context first.* Spaces isolate personal and project work, and when no rationale is recorded for a decision, Pudding says *“rationale unknown”* instead of guessing from a manual.

- **“Stop spamming me with daily AI briefings and asking for scary OS permissions.”**
  Noisy morning digests feel creepy and get muted within a week.
  *Activity tracking starts **off**.* There are no daily briefings. New Chat surfaces at most one dismissible unfinished item, and 6 calm SVG poses reflect real Agent state—hit `Esc` anytime to jump straight back to your editor.

## See it in action

**Day 1 — Drop a file and chat naturally**
Drop `offline-spec.pdf` and say: *“Use SQLite for the local demo—Postgres stays for prod. And this weekend I’ll take the train instead of driving.”*
Pudding keeps your PDF read-only, records the scoped decision, and logs the train as a one-off trip note without overwriting your driving preference.

**Day 2 — Press `⌘N` or open your coding agent**
Ask in Pudding: *“Why did we pick SQLite, and does the manual actually support offline sync?”* Pudding recalls your decision, cites the exact read-only PDF passage, and tells you honestly if you never stated *why*—instead of making up a reason from the manual.
Or query the same explicitly shared project from **Codex, Claude Code, Cursor, or another MCP-compatible Agent Harness** via `pudding-mcp` (`recall_wiki` / `fetch_memory`)—and any new note an external agent suggests (`store_memory`) lands safely in **Memory → Pending** for you to review.

## What's inside

- **Open to your Agent Harnesses via local MCP (`pudding-mcp`)** — Expose explicitly shared project memories and indexed docs over local stdio MCP to **Codex, Claude Code, Cursor, and other Agent Harnesses**. Token hashes stay local, revocation is instant, and external `store_memory` suggestions land in **Pending** review.
- **Auditable, reversible memory** — Scoped decisions, events, and preferences with `Turn context`, `before → after` history, pending duplicate/conflict review, undo, and zero-leak forget.
- **Read-only sources + living local Wiki** — Local PDFKit/Vision OCR, `notes/` line-diff review, multi-turn chat distillation, Ollama auto-Wiki, cloud per-doc confirmation, plus optional read-only Obsidian mount and isolated `Pudding/` export.
- **Quiet macOS companion** — 6 layered SVG poses driven by real Agent state, menu bar controls, `Esc` dismiss, keyboard access, reduced motion, and observation **off**.
- **Native stack, zero heavy backend** — Tauri, Rust, SQLite, and FTS5 via the [Rust Agent Runtime](crates/agent-runtime/src/runner.rs). No Node/Bun sidecar, no Python runtime, no Neo4j, no external vector server.

## Quick start (macOS)

**Prerequisites:** Xcode Command Line Tools · Stable Rust · Node.js 22.19+ · `pnpm` 10 · Optional [Ollama](https://ollama.com/) (`ollama pull qwen2.5:7b`) or a cloud API key

```sh
pnpm install --frozen-lockfile
pnpm tauri dev

# Standalone debug app → target/debug/bundle/macos/Pudding.app
pnpm tauri build --debug --bundles app
```

> **No API key or Ollama yet?** Pick **Local demo** on launch to explore poses, notes, and cross-chat recall immediately.

**Four quick things to try:**
1. Drop a PDF, Markdown file, or screenshot into **Library → Documents** and inspect its citation—or click **Undo indexing**.
2. Click **Add to notes** under any reply (or distill a multi-turn thread) and review the diff before saving.
3. Say *“We decided to use SQLite for Atlas. I prefer short replies.”*, restart, hit `⌘N`, and ask *“What did we decide for Atlas?”*.
4. Create a project space in **Memory**, attach a document passage as evidence, and search `SQLite` in **Memory → All** for exact character offsets and PDF page numbers.

## Under the hood

One rule keeps the whole system trustworthy: **LLMs understand and propose. Deterministic Rust validates and enforces.**

```mermaid
flowchart TD
    S["Chats, PDFs, Markdown, web archives, screenshots"] --> L0["L0 · Raw Evidence\nImmutable turns & read-only files"]
    L0 --> L1["L1 · Fact & Claim Memory\nVersioned decisions, events, preferences, states"]
    L0 --> L2["L2 · Shared Semantic Layer\nDynamic entities, topics & root-evidence links"]
    L1 --> L2
    L2 --> L3["L3 · Living Wiki & Maintenance\nIngest / Query / Lint & diff drafts"]
    L0 --> L4["L4 · Bounded Agent Retrieval\n6 read-only ops, evidence ledger & budgets"]
    L1 --> L4
    L2 --> L4
    L3 --> L4
    L4 --> R["Grounded answer + versioned citations + unknown items"]
    L4 -. "minimal review clue only" .-> L3
```

- **Today (`V0.3.0` · `e31934c`)** — The [Rust Agent Runtime](crates/agent-runtime/src/runner.rs), [context builder](crates/agent-core/src/context.rs), [provider streaming layer](apps/desktop/native/src/providers.rs), Swift OCR helper, and SQLite schema v6 (`workspace-m1/pudding.sqlite3`) run locally with pre-reply local rules plus background LLM extraction and single-shot chat requests.
- **Next (`v4` proposal)** — Replacing regex auto-writes with unified semantic extraction, adding the shared SQLite semantic layer (dynamic entities/topics, root-evidence deduplication), continuous Wiki maintenance, and bounded read-only Agent retrieval—with **zero new mandatory runtime dependencies in Phases 0–4**. Optional local vector search (`sqlite-vec` + local embeddings) is gated on Phase 5 ablations. Deep dive: [MEMORY_ARCHITECTURE.md](docs/en/MEMORY_ARCHITECTURE.md) · [RUNTIME.md](docs/en/RUNTIME.md).

## Roadmap

**Shipped on `main` (`V0.3.0` · `e31934c`)**
- [x] Quiet 6-pose desktop companion, unified chat entry, `Esc` dismiss, activity tracking off
- [x] Local PDFKit/Vision OCR, Ollama auto-Wiki, `notes/` diff review, multi-turn chat distillation
- [x] Scoped memory with `before → after` timeline, duplicate/conflict review, one-off trip exceptions, per-turn no-record, and zero-leak forget
- [x] Optional read-only Obsidian vault mount + isolated `Pudding/` export with conflict skip & undo
- [x] Bundled `pudding-mcp` stdio server with per-project explicit sharing

**Coming next (`v4` Phases 0–5 & `V0.5`)**
- [ ] **Phase 0** — Fix deterministic defects (false regex writes, weekend date anchor, unified 240 Unicode scalar note limit) & freeze withdrawal rules
- [ ] **Phase 1–2** — Unified read-only evidence lookup, rebuildable per-turn chat index, 6 read-only ops, evidence ledger, trial budgets, and optional local planner
- [ ] **Phase 3–4** — Dynamic entities/topics with root-evidence deduplication, unified `claim` extraction (with trip compatibility view), and continuous Wiki maintenance with manual-edit protection
- [ ] **Phase 5 & evaluation** — Target-driven **16 synthetic scenario groups (A–P)**, **6 long-term 90-day virtual user trajectories**, and controlled ablations (`FTS` → `+Wiki` → `+Entities` → `+Agentic Retrieval` → `+Optional Vectors`)
- [ ] **V0.5 release** — Live OpenAI/DeepSeek/custom verification, URL web archiving, zero-config sample pack, and standalone macOS `.dmg`

## Details & operational guides

<details>
<summary>Current prototype status, limits & storage notes</summary>

- **Model providers**: **Ollama** (`qwen2.5:7b`) verified end-to-end. OpenAI, DeepSeek, and custom Chat Completions endpoints are wired with local storage and request preview, pending live verification.
- **Chat & document limits**: Single-shot requests send system instructions, current input, up to 6 recent same-chat exchanges, plus optional 1 trip, up to 2 memories, and 2 Wiki excerpts. Automatic-match cloud previews expire after 5 minutes. Files: UTF-8 Markdown, TXT, PDF, PNG, or JPEG up to 16 MiB; unlocked PDFs up to 200 pages and 32 chunks.
- **Storage & license**: Local SQLite (`workspace-m1/pudding.sqlite3`), `notes/`, and `credentials.json` (mode `0600`) are currently stored unencrypted in the macOS app data directory. This build starts with an empty workspace and does not import legacy databases. An open-source license has not yet been selected.

</details>

<details>
<summary>Local backups & restore</summary>

Open **Settings → Local backups → Back up now**. Snapshots include saved chats and drafts, memories, captured sources, Wiki history, and Pudding Markdown notes; they exclude provider settings, credentials, and external folder originals.

Choose a date and confirm **Restore and restart**. Pudding normally saves a safety snapshot first and opens a separate copy after restart (`restored-<id>/`, selected by `active-workspace`). If the workspace failed to load, recovery requires separate confirmation and skips the automatic snapshot. Reconnect external folders manually.

Snapshots are unencrypted SQLite files under `backups/` on the same disk as the workspace. Previous workspaces remain on disk; forgetting a memory does not erase older snapshots. Deleting a backup removes only the selected snapshot.

</details>

<details>
<summary>Local MCP server (<code>pudding-mcp</code>)</summary>

The macOS bundle includes `pudding-mcp`. For a standalone build, run `cargo build -p pudding-mcp`. Start the desktop app once to upgrade the workspace; no network listener is required.

1. In **Memory**, select a project. In **Settings → Local MCP connections**, choose a preset (Codex, Claude Code, or Cursor) and grant read access, suggestion submission, or both. New projects share nothing by default.
2. Choose **Authorize and generate configuration**, then **Write client configuration** (for presets) or **Copy configuration** (also usable in other stdio MCP-compatible Agent Harnesses), and restart the client. The config holds a plaintext bearer token in `PUDDING_MCP_TOKEN`; keep it out of repositories. The client label identifies the grant, not a verified executable.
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

## Documentation

| Looking for... | Read |
| --- | --- |
| What's built and what's next | [Development progress](docs/en/PROGRESS.md) |
| Settled product decisions | [Product direction](docs/en/PRODUCT.md) |
| Staged milestones & evaluations | [MVP scope and acceptance](docs/en/MVP.md) |
| Data flow, Wiki safety & permissions | [Architecture proposal](docs/en/ARCHITECTURE.md) |
| v4 dynamic memory, living Wiki & retrieval | [Memory & Wiki architecture proposal](docs/en/MEMORY_ARCHITECTURE.md) |
| Rust runtime, compaction & semantic layer | [Runtime & memory graph proposal](docs/en/RUNTIME.md) |
| Companion poses & interaction design | [Interaction design](docs/en/DESIGN.md) |
| Multi-language behavior | [Internationalization](docs/en/I18N.md) |
| How coding agents contribute here | [Working agreements](AGENTS.md) |
