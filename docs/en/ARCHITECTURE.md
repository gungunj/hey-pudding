# Client architecture proposal

[简体中文](../zh-CN/ARCHITECTURE.md) · [Overview](../../README.md)

Keep character reactions local. Invoke a model for language understanding or tasks. Initial candidates are macOS, Tauri, Rust, React, TypeScript and SQLite. Prototype focus, dragging, multi-display behavior and idle resource use before adopting the stack.

## Implemented chat path

React manages settings, previews and streaming display. The [Rust host](../../src-tauri/src/harness.rs) selects up to six recent model exchanges from the current chat, limiting input to 16,000 bytes and input plus history to 24,000 bytes. Each text-only turn allows one model request. The model cannot use tools, track activity or write memories directly.

1. The [Pi sidecar](../../runtime/agent.ts) runs pi-agent-core with pi-ai generating Chat Completions requests. It starts with a cleared environment and receives the turn context on standard input.
2. The [pipe bridge](../../src-tauri/src/pi.rs) carries requests and events. Rust retains the destination and request body for single-use approval. Remote previews expire after five minutes. Rust reads the Keychain after approval and keeps credentials out of Pi.
3. Rust disables redirects and forwards the HTTP response stream to Pi for parsing. The UI displays text deltas and commits only completed replies to the session. Cancellation or a 120-second timeout terminates the process and preserves the draft. Process separation does not provide an OS sandbox.

## Implemented local storage and trip memory

[Session persistence](../../src/workspace.ts) coalesces changes during writes and sends changed drafts and new turns. The [Rust store](../../src-tauri/src/storage.rs) commits chats, turns and workspace state in one SQLite transaction. Stale revisions cannot overwrite newer data. A read failure starts a temporary session.

[Local rules](../../runtime/memory.ts) detect clues only in user messages and retain the chat ID and turn index. Pudding asks about dates in chat. Only a direct reply in the same chat can confirm them. The confirmed dates and time zone control the map. The desktop window reads only the map flag for this feature. Withdrawal, expiry and source deletion clear the trip. General semantic retrieval and multiple events remain proposals.

## Data flow and ownership

```text
Consent → Observation → Clue ─┐
Chat ─────────────────────────┴→ Event review → Memory → Theme → Desktop / Home
Chat selection → Wiki draft → Review → Markdown → Search / Backlinks
Task + approved excerpts → Agent loop → Adapter → Result draft
```

| Module | Owns | Boundary |
| --- | --- | --- |
| Desktop and Home | Themes, actions and task status | Share state. Animations never initiate inference. |
| Observation | Subscribe to allowed sources, filter exclusions before aggregating locally | Off by default. Revocation stops subscriptions and clears pending events. |
| Memory | Source, confirmation, validity and corrections | Clues can prompt confirmation. Expired or withdrawn events cannot restore a theme. |
| Knowledge | Sources, documents, revisions, backlinks and search | Write only in approved folders. Citations resolve to messages or imported excerpts. |
| Agent loop | Select minimal context, check permissions and budgets, call tools and verify results | Treat external content as data. Authorize tool use separately. |
| Adapters | Advertise capabilities and map external task IDs, states and results | Expose unsupported operations. Launch alone cannot establish completion. |

## When an event ends

Proposed fields include `id`, `kind`, `sourceRef`, `status`, `endsOn` and `timeZone`. User input and authorized clues can both prompt review. Expire at midnight following the last confirmed local day. Recompute the theme at startup, resume and date changes. Corrections or early completion also clear derived prompts.

## Files and safe edits

1. Keep conversations, events, grants, tasks and rebuildable indexes in private app storage. Markdown files hold the canonical text. Read only selected vault scopes. Default writes to an approved `Pudding/` folder. Check resolved paths before writing.
2. Match existing topics first. Store the target, sources, base revision and operation ID with the draft. Preview differences and distinguish suggestions, decisions and conflicts. Discard rejected drafts.
3. Check the file revision at write time. Preserve both versions on conflict and request a merge. Update search and backlinks after success. Deduplicate retries by operation ID. Check the revision again before undoing.
4. Deleted sources show “Source deleted.” Offer to review affected notes. Never recover removed text from a cache. Keep private transcripts out of exports.

## Permissions and failures

Separate activity access, remote model processing, folder writes and agent delegation. Preview the actual outbound content and destination. Reading, editing and local search should work offline. Omit raw titles, transcripts and secrets from logs by default.

Tasks move through proposal, approval, execution and review. Bound the loop by time and step count. After a lost connection, report “Outcome unknown” and check the existing job ID before retrying. Only show “Canceled” after confirmation. Test specific integrations and budgets in a prototype.
