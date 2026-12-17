# Pudding

[简体中文](README.zh-CN.md)

**A local-first AI memory & living Markdown Wiki for macOS — auditable, reversible, and never touches your original files.**

People work on the same project across dozens of AI chats, PDFs, and screenshots. Two weeks later, recovering a decision means digging through dead threads. Pudding turns scattered chats and documents into a traceable local Wiki and cross-session memory, paired with a quiet desktop companion that reflects your current state without stealing focus.

## Core principles

- **Strictly read-only sources** — Dropped PDFs, Markdown files, and screenshots are stored as deduplicated local read-only copies. Pudding only writes to its own Local Wiki and never overwrites your personal notes or original files.
- **Send once**. Press Enter or click Send to share the message, system instructions, recent context and selected references with the current model. Cloud profiles default to manual selection. With automatic retrieval enabled, Pudding asks before sending automatically matched local material.
- **Traceable & reversible by default** — Every Wiki entry and memory links back to its exact source message or excerpt. Review line-by-line diffs before saving notes, compare manual edits against model revisions, or **Undo indexing** for any file in one click.
- **Calm, native macOS footprint** — Built with Tauri, Rust, SQLite, and [Pi Agent Core](src/agent/piRuntime.ts) in the WebView (no bundled Bun/Node server). The desktop companion floats quietly as an ambient status indicator; press `Esc` to return focus to your editor immediately.

## Current status (V0.3.0 · macOS prototype)

| Area | Status | Details |
| --- | --- | --- |
| **Wiki & OCR** | Cloud verification pending | PDFKit and Vision extract text locally. Ollama indexes automatically. OpenAI, DeepSeek and custom compatible endpoints default to per-document confirmation. Topics, backlinks, citations and undo stay local. |
| **Chat-to-Notes & Traceability** | Working | Save any reply into local Markdown notes (`notes/`) with line-by-line diff review, source provenance, and `Cmd+K` search across notes and history. |
| **Context Retrieval & Audit** | Working | Ollama defaults to automatic retrieval. Cloud profiles default to manual selection and offer optional automatic lookup with inline review. |
| **Desktop Companion & Quick Chat** | Working | Floating macOS companion, menu bar controls, `Esc` to dismiss, `⌘N` new chat, `⌘,` settings. Activity tracking is **off**. |
| **Next-Day Memory** | Local rules | Capture project decisions, tasks or events and preferences in English or Chinese. Search, recall across chats, jump to a source, reschedule or forget. Trip confirmation and map mode remain available. |
| **Model Providers** | Partial | **Ollama** (`qwen2.5:7b`) verified end-to-end. OpenAI, DeepSeek, and custom Chat Completions endpoints are wired with Keychain storage and request preview, pending live verification. |

> **Storage & license note:** Local SQLite (`workspace/pudding.sqlite3`) and `notes/` are currently stored unencrypted in the macOS app data directory. We plan to open source Pudding and have yet to choose a license.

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

The debug build is output at `src-tauri/target/debug/bundle/macos/Pudding.app`.

### Core workflows to try

1. **Capture and index**. Open **Library → Documents** and drop a sample PDF, Markdown file or screenshot. Ollama indexes automatically. For a cloud model, choose **Add to Wiki** and check the file, model and destination before sending. Inspect the original via a citation or choose **Undo indexing** to remove the contribution.
2. **Chat-to-Notes**: Under any chat reply, choose **Add to notes** to create or append to a Markdown note. Switch to **Changes** to review a line-by-line diff before saving, and use **Turn context** to jump back to cited messages.
3. **Next-day recall**: Send *"I'm thinking of going to the coast this weekend. The route is undecided."* Confirm the dates, quit and reopen the app, press `⌘N`, and ask *"What did we leave open yesterday?"* Select **Original message** to locate the source, reschedule with a new date, or say *"Forget this trip"* to clear the memory while keeping your chat and notes.

4. **Multiple memories**. Use the local demo or a configured model. Send “We decided to use SQLite for Atlas. Task: submit the report tomorrow. I prefer short replies.” Inspect the saved notices. Restart the desktop app, press `⌘N` and ask “What did we decide for Atlas?” or “What are my tasks?” Search, reschedule or forget an entry in **Local memory**. Reloading the browser demo clears its data.

Local rules read user statements from completed turns. Short statements and explicit labels such as “Decision:”, “Task:” and “Preference:” work best. Rules can miss or misclassify statements. Old chats are never backfilled. Forgetting removes the memory and links while preserving original chats, historical answers and notes. Deleting a chat removes memories sourced from that chat. Event dates help retrieval and do not trigger reminders.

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

By default Pudding saves keys in macOS Keychain per provider and base URL. It reuses a saved key in memory, reading it on the first request after restart. macOS may request permission. Updating or removing a key in settings updates the cache. Choose “This session only” and enter a temporary key to avoid Keychain access. Enter it again after quitting. This leaves previously saved keys intact.

For each provider, start a fresh chat and ask for a short poem. Verify that a single send starts streaming. Manually attach a synthetic memory and ask about Atlas. The selection should travel with the message. Enable “Auto search with review”, match a local source and inspect the destination and excerpts inline. Cancel to keep the draft or choose “Send without references” to send immediately without the excerpts. Direct recall can be answered locally and cannot verify cloud access.

## Architecture & privacy boundaries

- **No local agent daemon**: [Pi Agent Core](src/agent/piRuntime.ts) manages turns in the WebView. The [local Rust chat module](src-tauri/src/agent/mod.rs) prepares context and the [provider layer](src-tauri/src/providers/mod.rs) handles Keychain lookup, requests, and SSE streaming directly. A separate Swift helper handles document extraction.
- **Cloud permissions**. Automatic chat retrieval and cloud Wiki indexing have separate controls. Chat previews expire after 5 minutes. Canceling the preview sends nothing. Wiki indexing defaults to per-document confirmation.
- **Chat request scope**: Sends the system prompt, current input, and up to 6 recent exchanges from the same chat, plus an optional trip, up to 2 memories and 2 Wiki excerpts. Removing references leaves ordinary same-chat history in place.
- **Current document limits**: UTF-8 Markdown, TXT, PDF, PNG, or JPEG up to 16 MiB; unlocked PDFs up to 200 pages and 32 processing chunks.

<details>
<summary>Checks & tests</summary>

```sh
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
pnpm build
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings

# Optional live streaming test (requires local Ollama + qwen2.5:7b)
cargo test --manifest-path src-tauri/Cargo.toml local_stream -- --ignored
cargo test --manifest-path src-tauri/Cargo.toml local_wiki -- --ignored
```

</details>

## Reading guide

| Question | Document |
| --- | --- |
| What is built and what is next? | [Development progress](docs/en/PROGRESS.md) |
| Which decisions are settled? | [Product direction](docs/en/PRODUCT.md) |
| What should the staged milestones prove? | [MVP scope and acceptance](docs/en/MVP.md) |
| How does Pudding handle data, Wiki edits and delegated work? | [Architecture proposal](docs/en/ARCHITECTURE.md) |
| How do the companion, Home and Workspace fit together? | [Interaction design](docs/en/DESIGN.md) |
| Can I chat in Chinese while using an English interface? | [Internationalization](docs/en/I18N.md) |
| How should coding agents work here? | [Working agreements](AGENTS.md) |
