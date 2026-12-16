# Pudding

[简体中文](README.zh-CN.md)

A desktop companion that changes with your day.

> Mention a weekend by the sea. The next morning, Pudding is studying a map. Click to pick up the route you were discussing yesterday. If plans change, just say so.

**macOS prototype · V0.2.3.** The companion, Home and quick chat support streaming model replies. Activity tracking is off. Chats, drafts and one trip memory survive a restart. We plan to open source Pudding and have yet to choose a license.

## Run locally

On a Mac, install Xcode Command Line Tools, stable Rust, Node.js 22.19+, and pnpm 10.

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

Build on the target Mac. [Pi Agent Core](src/agent/piRuntime.ts) manages model turns in the WebView without bundling Bun or Node.js. The [local Rust chat module](src-tauri/src/agent/mod.rs) prepares context. The [provider layer](src-tauri/src/providers/mod.rs) sends requests and parses streaming responses. No Agent server is required. Remote previews expire after five minutes. The build compiles a separate Swift document extractor.

Click Pudding for quick chat or drag to move. Use the menu bar icon to open Home, hide or restore Pudding, or quit. Escape dismisses the window, ⌘N starts a chat and ⌘, opens settings. Home offers up to two recent chats. Selecting one resumes it without sending anything.

## Try next-day recall

1. Send “I’m thinking of going to the coast this weekend. The route is undecided.” Pudding asks about the dates in chat. Check the dates and time zone, then reply “Yes” or “No thanks”. Pudding opens a map after confirmation.
2. Quit and reopen the app. Press ⌘N and ask “What did we leave open yesterday?” Select “Original message” to locate the source.
3. Say “Move my trip to 2027-05-01 to 2027-05-03” or “The route is settled” to update the plan. Say “I was looking it up for a friend” or “Forget this trip” to put the map away and keep the chat. The trip expires after its last day in the confirmed time zone.

Local English and Chinese rules cover one trip at a time. Suggested dates are editable. Unmatched inputs follow the normal chat path. Replies labeled “Local memory” stay out of model requests.

Open Local memory in the sidebar or choose Review trip memory after confirming a trip. Select the trip to reschedule or forget it, or select the original message to return to the chat. Notes citing that message appear below it. Forgetting the trip puts away the map and keeps chats and notes.

The desktop app saves drafts, completed turns and trip state to `workspace/pudding.sqlite3` in the app data directory. The database has no separate encryption. Confirm deletion from the chat header to remove that chat and its linked trip. Historical replies in other chats remain. Browser previews do not persist chats.

## Save a conversation as a note

In the main window, choose **Turn context** below a reply to inspect the linked trip and jump to a cited message. The panel also previews notes citing that turn or its source. These links stay local. Press Escape to dismiss the panel.

Chat replies render Markdown (including GFM tables and task lists) without loading remote images or opening links directly. Choose **Add to notes** under a reply and **Create a note**. Edit the Markdown, switch to **Preview** to check formatting, and choose **Save note**. Only your selected message seeds the draft. Expand the source to check Pudding’s reply. No model request is made.

In a different chat, select the same note to append a message. Switch to **Changes** to review a line-by-line diff before saving, or cancel and discard the draft. Open **Library** in the sidebar (or press `Cmd+K` / `Ctrl+K`) and choose **Personal notes** to search across saved notes and chat history, edit notes, or jump back to their original messages. Deleting a chat keeps the note and marks its source as deleted.

The desktop app stores unencrypted Markdown in the app data directory under `notes/`. The final comment contains local source references. If the file has changed, keep your edits in a separate copy. Unsaved edits and browser preview notes are temporary.

## Local LLM Wiki

Open **Library** and choose or drop one UTF-8 Markdown or TXT file, PDF, PNG or JPEG (up to 16 MiB). The Mac stores a read-only copy, deduplicated by content. PDFKit extracts PDF text. Vision reads images and PDF pages without a text layer. Locked PDFs, PDFs over 200 pages and documents over 32 processing chunks need a shorter or readable copy.

With Ollama selected, new imports are processed locally in sequence. Other providers only store the copy. Select a local model and use **Add to Wiki** for earlier files or retries. Pudding proposes topics, tries to reuse existing titles and links topics sharing a source. Matching titles share one page. Short sets of overlapping passages get a combined overview. Review the excerpts and originals before relying on model summaries or OCR.

Open **Library → Wiki** to search the topic tree or browse summaries by document. Older topics without categories appear under their source name. Follow inline links, check backlinks and open the original source below the article. **Graph** shows the current topic’s connections. Edit a page in Markdown and use its history to revisit saved revisions. The generated content remains available for comparison.

Wiki entries live in the local workspace database and render as Markdown. **Undo indexing** removes one file’s contributions and invalidates dependent overviews while keeping the source. Removing the copy also removes its contributions. Personal notes stay separate and are never overwritten by indexing. No source is automatically sent to a cloud model.

## Model settings

Click the model name in the composer or open Settings. Select a provider, enter a model ID and choose Save model. Each provider retains its last configuration. Browser previews only offer scripted replies.

- **Ollama** defaults to `127.0.0.1:11434`. Start Ollama and run `ollama pull qwen2.5:7b`, or enter an installed local chat model ID. Streaming and conversational context were verified with this default model. Choose Local demo for scripted replies.
- **OpenAI, DeepSeek and custom endpoints** require streaming Chat Completions. For custom endpoints enter the HTTPS API base such as `https://example.com/v1`, excluding `/chat/completions`. Remote inference remains unverified. Keys are stored in macOS Keychain per provider and base URL. Leave the field blank to reuse the key for that address. Remove the old key before switching custom endpoints if desired. Keep secrets out of URLs.
- **Request scope** includes the system prompt, current input and up to six recent model exchanges from the same chat, including earlier models after switching. Review the destination and request body before each remote call. Canceling the preview sends nothing. Stopping the stream cannot guarantee billing stops. Failures and timeouts preserve the draft for retry.
- **Auto search** matches the question to a current confirmed trip and up to two Wiki excerpts, preferring manual revisions. Short follow-ups can reuse the last turn’s sources in the same chat. Use the composer control to select sources or skip retrieval for this turn. Remote previews can be rebuilt without references. Referenced exchanges stay in local history and are excluded from automatic history replay.

The optional live test requires Ollama running locally with the default model installed.

```sh
cargo test --manifest-path src-tauri/Cargo.toml local_stream -- --ignored
```

## Check and package locally

```sh
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
pnpm build
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
pnpm tauri build --debug --bundles app
```

The debug build at `src-tauri/target/debug/bundle/macos/Pudding.app` runs without a development server.

## Reading guide

| Question | Document |
| --- | --- |
| Which decisions are settled? | [Product direction](docs/en/PRODUCT.md) |
| What should the first demo prove? | [MVP scope and acceptance](docs/en/MVP.md) |
| How does Pudding handle data, Wiki edits and delegated work? | [Architecture proposal](docs/en/ARCHITECTURE.md) |
| How do the companion, Home and Workspace fit together? | [Interaction design](docs/en/DESIGN.md) |
| Can I chat in Chinese while using an English interface? | [Internationalization](docs/en/I18N.md) |
| How should coding agents work here? | [Working agreements](AGENTS.md) |

Start with the product decisions, then see how the MVP picks up yesterday’s conversation.
