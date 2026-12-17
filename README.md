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
| **Local LLM Wiki & OCR** | Working | Drop Markdown, TXT, PDF, PNG, or JPEG (up to 16 MiB). Extracts text via macOS PDFKit and Vision OCR. Ollama locally proposes topics, merges pages, builds backlinks/cross-doc overviews, and supports one-click **Undo indexing**. |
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
- [Ollama](https://ollama.com/) with a local chat model (verified with `ollama pull qwen2.5:7b`), or use the built-in **Local demo** mode without a model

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

1. **Local LLM Wiki**: Open **Library** (`Cmd+K`), drop a PDF, Markdown file, or screenshot, and let Ollama extract topics with backlinks and cross-doc overviews. Click any citation to inspect the original source, edit pages with revision history, or click **Undo indexing** to revert cleanly.
2. **Chat-to-Notes**: Under any chat reply, choose **Add to notes** to create or append to a Markdown note. Switch to **Changes** to review a line-by-line diff before saving, and use **Turn context** to jump back to cited messages.
3. **Next-day recall**: Send *"I'm thinking of going to the coast this weekend. The route is undecided."* Confirm the dates, quit and reopen the app, press `⌘N`, and ask *"What did we leave open yesterday?"* Select **Original message** to locate the source, reschedule with a new date, or say *"Forget this trip"* to clear the memory while keeping your chat and notes.

4. **Multiple memories**. Use the local demo or a configured model. Send “We decided to use SQLite for Atlas. Task: submit the report tomorrow. I prefer short replies.” Inspect the saved notices. Restart the desktop app, press `⌘N` and ask “What did we decide for Atlas?” or “What are my tasks?” Search, reschedule or forget an entry in **Local memory**. Reloading the browser demo clears its data.

Local rules read user statements from completed turns. Short statements and explicit labels such as “Decision:”, “Task:” and “Preference:” work best. Rules can miss or misclassify statements. Old chats are never backfilled. Forgetting removes the memory and links while preserving original chats, historical answers and notes. Deleting a chat removes memories sourced from that chat. Event dates help retrieval and do not trigger reminders.

### Read-only Obsidian vault (first V0.4 increment)

In the desktop app, choose **Library → Documents → Connect folder** and select a vault or subfolder. Pudding stores its location and Markdown copies in the workspace SQLite database. Search by relative path and inspect the text. Connecting and refreshing never call a model. With Ollama selected, add individual notes to the Wiki or undo their contributions.

- Connect one folder at a time. Refresh manually for additions, edits and deletions. Moving or changing a note withdraws the previous version’s Wiki contributions. Unchanged notes retain their results. A failed read preserves the last snapshot.
- Only nonempty UTF-8 `.md` and `.markdown` files are included. Hidden entries, symbolic links, multiply linked files and `Pudding/` subfolders are skipped. Limits are 16 MiB per file, 128 MiB total and 5,000 notes. Choose a smaller subfolder if the total exceeds either limit.
- Confirm **Disconnect** to remove the connected copies and their Wiki contributions. Originals, independent imports, personal notes and chat history remain intact. This increment maintains only the app’s local Wiki and writes nothing into Obsidian.

### Cloud model acceptance after key setup

In desktop settings choose OpenAI, DeepSeek or a custom endpoint. Enter an available model ID and API key. For custom providers enter the HTTPS API base without `/chat/completions`. Enter secrets only in settings. Keep them out of chat and project files.

By default Pudding saves keys in macOS Keychain per provider and base URL. It reuses a saved key in memory, reading it on the first request after restart. macOS may request permission. Updating or removing a key in settings updates the cache. Choose “This session only” and enter a temporary key to avoid Keychain access. Enter it again after quitting. This leaves previously saved keys intact.

For each provider, start a fresh chat and ask for a short poem. Verify that a single send starts streaming. Manually attach a synthetic memory and ask about Atlas. The selection should travel with the message. Enable “Auto search with review”, match a local source and inspect the destination and excerpts inline. Cancel to keep the draft or choose “Send without references” to send immediately without the excerpts. Direct recall can be answered locally and cannot verify cloud access.

## Architecture & privacy boundaries

- **No local agent daemon**: [Pi Agent Core](src/agent/piRuntime.ts) manages turns in the WebView. The [local Rust chat module](src-tauri/src/agent/mod.rs) prepares context and the [provider layer](src-tauri/src/providers/mod.rs) handles Keychain lookup, requests, and SSE streaming directly. A separate Swift helper handles document extraction.
- **No silent cloud uploads**: Local documents are never automatically sent to cloud models. Remote previews expire after 5 minutes; canceling sends nothing.
- **Request scope**: Sends the system prompt, current input, and up to 6 recent exchanges from the same chat, plus an optional trip, up to 2 memories and 2 Wiki excerpts. Removing references leaves ordinary same-chat history in place.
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
