# Pudding

[简体中文](README.zh-CN.md)

**A local-first AI memory & living Markdown Wiki for macOS — auditable, reversible, and never touches your original files.**

People work on the same project across dozens of AI chats, PDFs, and screenshots. Two weeks later, recovering a decision means digging through dead threads. Pudding turns scattered chats and documents into a traceable local Wiki and cross-session memory, paired with a quiet desktop companion that reflects your current state without stealing focus.

## Core principles

- **Strictly read-only sources** — Dropped PDFs, Markdown files, and screenshots are stored as deduplicated local read-only copies. Pudding only writes to its own Local Wiki and never overwrites your personal notes or original files.
- **Send once**. Press Enter or click Send to share the message, system instructions, recent context and selected references with the current model. Cloud profiles default to manual selection. With automatic retrieval enabled, Pudding asks before sending automatically matched local material.
- **Traceable & reversible by default** — Every Wiki entry and memory links back to its exact source message or excerpt. Review line-by-line diffs before saving notes, compare manual edits against model revisions, or **Undo indexing** for any file in one click.
- **Calm, native macOS footprint** — Built with Tauri, Rust, SQLite, and [Rust Agent Runtime](crates/agent-runtime/src/runner.rs) (no bundled Bun/Node server). The desktop companion floats quietly as an ambient status indicator; press `Esc` to return focus to your editor immediately.

## Current status (V0.3.0 · macOS prototype)

| Area | Status | Details |
| --- | --- | --- |
| **Wiki & OCR** | Cloud verification pending | PDFKit and Vision extract text locally. Ollama indexes automatically. OpenAI, DeepSeek and custom compatible endpoints default to per-document confirmation. Topics, backlinks, citations and undo stay local. |
| **Chat-to-Notes & Traceability** | Working | Save any reply into local Markdown notes (`notes/`) with line-by-line diff review, source provenance, and `Cmd+K` search across notes and history. |
| **Context Retrieval & Audit** | Working | Ollama defaults to automatic retrieval. Cloud profiles default to manual selection and offer optional automatic lookup with inline review. |
| **Desktop Companion & Quick Chat** | Working | Floating macOS companion, menu bar controls, `Esc` to dismiss, `⌘N` new chat, `⌘,` settings. Activity tracking is **off**. |
| **Next-Day Memory** | Local rules | Capture project decisions, tasks or events and preferences in English or Chinese. Search, recall across chats, jump to a source, reschedule or forget. Trip confirmation and map mode remain available. |
| **Model Providers** | Partial | **Ollama** (`qwen2.5:7b`) verified end-to-end. OpenAI, DeepSeek, and custom Chat Completions endpoints are wired with local file storage and request preview, pending live verification. |

> **Storage & license note:** Local SQLite (`workspace-m1/pudding.sqlite3`) and `notes/` are currently stored unencrypted in the macOS app data directory. This build starts with an empty workspace and does not import the old database. Independent Markdown notes remain available. We plan to open source Pudding and have yet to choose a license.

### Local backups

In the desktop app, open **Settings → Local backups → Back up now**. A snapshot includes saved chats and drafts, memories, captured sources, Wiki history and Pudding Markdown notes. It excludes provider settings, credentials and the originals in external folders.

Choose a date and confirm **Restore and restart**. Pudding normally saves a snapshot first, then opens a separate copy after restart. If the workspace failed to load, recovery requires separate confirmation and skips that automatic snapshot. Reconnect external folders manually.

Snapshots are unencrypted SQLite files under `backups/` in the app data directory. They share the same disk as the workspace. Restored copies live under `restored-<id>/`, selected by `active-workspace`. Previous workspaces remain on disk. Forgetting a memory does not erase older copies. Deleting a backup removes only the selected snapshot.

## Run locally

### Prerequisites (macOS)

- Xcode Command Line Tools
- Stable Rust
- Node.js 22.19+ and `pnpm` 10
- Optional model setup. Install [Ollama](https://ollama.com/) and run `ollama pull qwen2.5:7b`, or configure a cloud provider in Settings. **Local demo** works without a model.

### Start development build

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

To build a standalone `.app` bundle without a dev server:

```sh
pnpm tauri build --debug --bundles app
```

The debug build is output at `target/debug/bundle/macos/Pudding.app`.

### Core workflows to try

1. **Capture and index**. Open **Library → Documents** and drop a sample PDF, Markdown file or screenshot. Ollama indexes automatically. For a cloud model, choose **Add to Wiki** and check the file, model and destination before sending. Inspect the original via a citation or choose **Undo indexing** to remove the contribution.
2. **Chat-to-Notes**: Under any chat reply, choose **Add to notes** to create or append to a Markdown note. Switch to **Changes** to review a line-by-line diff before saving, and use **Turn context** to jump back to cited messages.
3. **Next-day recall**: Send *"I'm thinking of going to the coast this weekend. The route is undecided."* Confirm the dates, quit and reopen the app, press `⌘N`, and ask *"What did we leave open yesterday?"* Select **Original message** to locate the source, reschedule with a new date, or say *"Forget this trip"* to clear the memory while keeping your chat and notes.

4. **Multiple memories**. Use the local demo or a configured model. Send “We decided to use SQLite for Atlas. Task: submit the report tomorrow. I prefer short replies.” Inspect the saved notices. Restart the desktop app, press `⌘N` and ask “What did we decide for Atlas?” or “What are my tasks?” Search, reschedule or forget an entry in **Local memory**. Reloading the browser demo clears its data.

5. **Check project isolation and correction on desktop.** Create Atlas in Local memory. Send “We decided to use SQLite for offline access.” Open the memory, choose Attach evidence and select a passage in an imported text document. Start a new chat and ask “Why did we choose SQLite?” Correct the decision, then undo it in Change history. Switch projects to verify the Atlas memories and recent chats disappear.

6. **Search original passages on desktop.** In **Memory → All**, search for `SQLite` or `离线`. Select a source passage to see its character range. Open text in context to highlight the original and see the saved URL for archived web pages. PDF results show the page number and open Quick Look. The personal space searches the local document library. Projects and Global search documents linked to active, confirmed memories in that space. A link makes the entire document searchable there. Removing the last such link stops that access.

Text imports, archived pages and mounted Markdown files are indexed locally. For an unindexed PDF or screenshot, open the document and choose **Extract text on this Mac**. Wiki indexing also saves extracted text locally. Finding a passage does not add it to a model request or turn it into a memory. Queries shorter than three characters scan up to 2,000 eligible chunks. Use a longer query when results are incomplete.

Personal, Global and each project have separate recall. A project chat can explicitly include personal preferences. An optional key such as `database.engine` lets manual entries of the same type and conclusion collect multiple sources. Conflicting claims wait for review. Forgetting is irreversible. Memories in local-only spaces, local-only entries and claims with document evidence stay out of model references. The desktop user still manages notes and the document library across spaces.

Local rules read user statements from completed turns. Short statements and explicit labels such as “Decision:”, “Task:” and “Preference:” work best. Rules can miss or misclassify statements. Old chats are never backfilled. Forgetting removes the memory and links while preserving original chats, historical answers and notes. Deleting a chat removes its evidence. Memories without remaining evidence leave recall. Event dates help retrieval and do not trigger reminders.

### Local MCP server

The macOS app bundles `pudding-mcp`. For a standalone development build, run `cargo build -p pudding-mcp`. Start the desktop app once to upgrade the workspace. No network listener is needed.

1. In **Memory**, select a project. In **Settings → Local MCP connections**, choose Codex, Claude Code or Cursor. Grant read access, permission to submit suggestions, or both. A new project shares nothing by default.
2. Choose **Authorize and generate configuration**, then **Write client configuration** or **Copy configuration**. Restart the client. The generated entry contains a plaintext bearer token in `PUDDING_MCP_TOKEN`. Anyone with it has the connection's permissions. Keep it out of repositories. The client label identifies the grant, not a verified executable.
3. Select individual confirmed memories and indexed documents. All readers of this project can search those items, including the full text of checked documents. An external client may send results to its model. Device-only content and mounted folders are excluded. Editing a memory clears its share.
4. Try `recall_wiki` with `{"query":"SQLite"}` for source passages and matching Wiki topics. Use `store_memory` with `{"op_id":"atlas-1","kind":"decision","body":"Atlas uses SQLite"}` to submit a suggestion. Reuse the operation ID only for retries. Confirm the suggestion in Memory and explicitly share it before querying with `fetch_memory`. Undo confirmation in Change history to remove it from the shared results.
5. **Revoke** disables the token on the next call. Remove the inactive entry in the client separately. Restoring a backup clears all grants and shares. These controls govern service calls and cannot isolate other programs running as the same macOS user.

### Wiki indexing and cloud permissions

- **Local processing**. Ollama automatically indexes individual files, archived web pages and notes added to Sources. It can use earlier titles and excerpts to write cross-document overviews. If an overview fails or times out, completed topics are preserved.
- **Confirm each document (default for cloud models)**. Imports first create read-only copies. For notes, choose **Save to Sources**, then **Documents → Add to Wiki**. Canceling the confirmation sends nothing. Each request includes indexing instructions, text extracted from this document and any topics generated from earlier chunks of the same document. Historical titles, excerpts and cross-document overviews stay local. Pudding merges matching titles on the Mac.
- **Optional automatic indexing**. In **Settings → Cloud Wiki indexing**, select **Automatically send new imports** and save. Future file imports, archived web pages and notes you add to Sources go directly to the configured model. Charges may apply. Editing the model ID or custom base URL resets this choice. Connecting or refreshing a vault never triggers indexing.
- **Cancel and retry**. Each document has a limit of 32 chunks and 15 minutes, including up to 2 minutes for local overviews. In **Documents**, cancel queued or running jobs and retry failures. Canceling or undoing cannot retract content already sent to a provider. Archiving a URL still contacts the original website.

### Read-only Obsidian vault (first V0.4 increment)

In the desktop app, choose **Library → Documents → Connect folder** and select a vault or subfolder. Pudding stores its location and Markdown copies in the workspace SQLite database. Search by relative path and inspect the text. Connecting and refreshing never call a model. Add individual notes to the Wiki or undo their contributions.

- Connect one folder at a time. Refresh manually for additions, edits and deletions. Moving or changing a note withdraws the previous version’s Wiki contributions. Unchanged notes retain their results. A failed read preserves the last snapshot.
- Only nonempty UTF-8 `.md` and `.markdown` files are included. Hidden entries, symbolic links, multiply linked files and `Pudding/` subfolders are skipped. Limits are 16 MiB per file, 128 MiB total and 5,000 notes. Choose a smaller subfolder if the total exceeds either limit.
- Confirm **Disconnect** to remove the connected copies and their Wiki contributions. Originals, independent imports, personal notes and chat history remain intact. This increment maintains only the app’s local Wiki and writes nothing into Obsidian.

### Cloud model acceptance after key setup

In desktop settings choose OpenAI, DeepSeek or a custom endpoint. Enter an available model ID and API key. For custom providers enter the HTTPS API base without `/chat/completions`. Enter secrets only in settings. Keep them out of chat and project files.

Pudding stores keys in plaintext in an app-local `credentials.json` file with mode `0600`. Processes running as the same user can read it.

In **Settings → Models**, **Automatically extract memories across models** starts on (existing per-service opt-outs remain respected until changed). Switching models keeps in-flight extractions bound to the original turn's model and lets new replies share up to three recent user questions from the same chat across models, while excluding `local_only` scopes and sources from cloud calls. Cloud extraction may incur an extra charge. Turning this switch off cancels pending tasks and keeps local rules active.

Open **Memory → Pending** to review possible duplicates, conflicts and external agent suggestions in this space. Compare sources, then edit and merge, keep both or dismiss the new memory. Undo a merge from the resulting memory’s details.

For each provider, start a fresh chat and ask for a short poem. Verify that a single send starts streaming. Manually attach a synthetic memory and ask about Atlas. The selection should travel with the message. Enable “Auto search with review”, match a local source and inspect the destination and excerpts inline. Cancel to keep the draft or choose “Send without references” to send immediately without the excerpts. Direct recall can be answered locally and cannot verify cloud access.

## Architecture & privacy boundaries

- **No local agent daemon**: [Rust Agent Runtime](crates/agent-runtime/src/runner.rs) manages turns. The [local Rust chat module](crates/agent-core/src/context.rs) prepares context and the [provider layer](apps/desktop/native/src/providers.rs) handles local key lookup, requests, and SSE streaming directly. A separate Swift helper handles document extraction.
- **Cloud permissions**. Automatic chat retrieval and cloud Wiki indexing have separate controls. Chat previews expire after 5 minutes. Canceling the preview sends nothing. Wiki indexing defaults to per-document confirmation.
- **Chat request scope**: Sends the system prompt, current input, and up to 6 recent exchanges from the same chat, plus an optional trip, up to 2 memories and 2 Wiki excerpts. Removing references leaves ordinary same-chat history in place.
- **Current document limits**: UTF-8 Markdown, TXT, PDF, PNG, or JPEG up to 16 MiB; unlocked PDFs up to 200 pages and 32 processing chunks.

<details>
<summary>Checks & tests</summary>

```sh
pnpm test
cargo test --workspace
pnpm build
cargo clippy --workspace -- -D warnings

# Optional live streaming test (requires local Ollama + qwen2.5:7b)
cargo test -p pudding local_stream -- --ignored
cargo test -p pudding local_wiki -- --ignored
```

</details>

## Reading guide

| Question | Document |
| --- | --- |
| What is built and what is next? | [Development progress](docs/en/PROGRESS.md) |
| Which decisions are settled? | [Product direction](docs/en/PRODUCT.md) |
| What should the staged milestones prove? | [MVP scope and acceptance](docs/en/MVP.md) |
| How does Pudding handle data, Wiki edits and delegated work? | [Architecture proposal](docs/en/ARCHITECTURE.md) |
| How will the Rust agent runtime, compaction and memory graph evolve? | [Runtime & memory graph proposal](docs/en/RUNTIME.md) |
| How do the companion, Home and Workspace fit together? | [Interaction design](docs/en/DESIGN.md) |
| Can I chat in Chinese while using an English interface? | [Internationalization](docs/en/I18N.md) |
| How should coding agents work here? | [Working agreements](AGENTS.md) |
