# Pudding

[简体中文](README.zh-CN.md)

A desktop companion that changes with your day.

> Mention a weekend by the sea. The next morning, Pudding is studying a map. Click to pick up the route you were discussing yesterday. If plans change, just say so.

**macOS prototype · V0.2.3.** The companion, Home and quick chat support streaming model replies. Activity tracking is off. Chats, drafts and one trip memory survive a restart. We plan to open source Pudding and have yet to choose a license.

## Run locally

On a Mac, install Xcode Command Line Tools, stable Rust, Node.js 22.19+, pnpm 10 and Bun (tested with 1.4.3).

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

Cargo uses Bun to compile [Pi Agent Core and pi-ai](runtime/agent.ts) into a sidecar bundled with the app. Build on the target Mac. The packaged app needs no separate Bun, Node.js or Pi installation. Each model turn starts one process. Remote previews expire after five minutes. The process exits on cancellation or completion.

Click Pudding for quick chat or drag to move. Use the menu bar icon to open Home, hide or restore Pudding, or quit. Escape dismisses the window, ⌘N starts a chat and ⌘, opens settings. Home offers up to two recent chats. Selecting one resumes it without sending anything.

## Try next-day recall

1. Send “I’m thinking of going to the coast this weekend. The route is undecided.” Pudding asks about the dates in chat. Check the dates and time zone, then reply “Yes” or “No thanks”. Pudding opens a map after confirmation.
2. Quit and reopen the app. Press ⌘N and ask “What did we leave open yesterday?” Select “Original message” to locate the source.
3. Say “Move my trip to 2027-05-01 to 2027-05-03” or “The route is settled” to update the plan. Say “I was looking it up for a friend” or “Forget this trip” to put the map away and keep the chat. The trip expires after its last day in the confirmed time zone.

Local English and Chinese rules cover one trip at a time. Suggested dates are editable. Unmatched inputs follow the normal chat path. Replies labeled “Local memory” stay out of model requests.

The desktop app saves drafts, completed turns and trip state to `workspace/pudding.sqlite3` in the app data directory. The database has no separate encryption. Confirm deletion from the chat header to remove that chat and its linked trip. Historical replies in other chats remain. Browser previews do not persist chats.

## Save a conversation as a note

Chat replies render Markdown (including GFM tables and task lists) without loading remote images or opening links directly. Choose **Add to notes** under a reply and **Create a note**. Edit the Markdown, switch to **Preview** to check formatting, and choose **Save note**. Only your selected message seeds the draft. Expand the source to check Pudding’s reply. No model request is made.

In a different chat, select the same note to append a message. Switch to **Changes** to review a line-by-line diff before saving, or cancel and discard the draft. Open **Notes** in the sidebar (or press `Cmd+K` / `Ctrl+K`) to search across saved notes and chat history, edit notes, or jump back to their original messages. Deleting a chat keeps the note and marks its source as deleted.

The desktop app stores unencrypted Markdown in the app data directory under `notes/`. The final comment contains local source references. If the file has changed, keep your edits in a separate copy. Unsaved edits and browser preview notes are temporary.

## Model settings

Click the model name in the composer or open Settings. Select a provider, enter a model ID and choose Save model. Each provider retains its last configuration. Browser previews only offer scripted replies.

- **Ollama** defaults to `127.0.0.1:11434`. Start Ollama and run `ollama pull qwen2.5:7b`, or enter an installed local chat model ID. Streaming and conversational context were verified with this default model. Choose Local demo for scripted replies.
- **OpenAI, DeepSeek and custom endpoints** require streaming Chat Completions. For custom endpoints enter the HTTPS API base such as `https://example.com/v1`, excluding `/chat/completions`. Remote inference remains unverified. Keys are stored in macOS Keychain per provider and base URL. Leave the field blank to reuse the key for that address. Remove the old key before switching custom endpoints if desired. Keep secrets out of URLs.
- **Request scope** includes the system prompt, current input and up to six recent model exchanges from the same chat, including earlier models after switching. Review the destination and request body before each remote call. Canceling the preview sends nothing. Stopping the stream cannot guarantee billing stops. Failures and timeouts preserve the draft for retry.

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
