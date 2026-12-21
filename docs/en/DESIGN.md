# Interaction design

[简体中文](../zh-CN/DESIGN.md) · [Overview](../../README.md) · [Memory & Wiki architecture](MEMORY_ARCHITECTURE.md) · [Runtime proposal](RUNTIME.md)

[Product decisions](PRODUCT.md) establish Chat as the main entry. This is the target interaction. See [progress](PROGRESS.md) for current behavior.

## Desktop and main window

Drag, pause, hide or summon the companion by keyboard. Drop screenshots or PDFs onto it. Click for quick chat and press Escape to return to the previous app. Expanding into the main window keeps the thread, draft and attachments. “Why?” on the character status explains the pose.

Restore the last selected chat if available, otherwise open New chat. Preserve drafts, document selection and scroll position across views. Background updates never take focus.

| Position | Interaction |
| --- | --- |
| Top left | Character and status, New chat, Search, Library and Memory. The Memory badge opens pending items and counts only the current space. |
| Middle left | Recent chats collapse and scroll independently. Selecting a title returns to that thread. |
| Bottom left | Show progress only during background work. Keep the companion toggle and Settings here. Settings covers models, memory and privacy, capabilities and connections, language and data. |
| Center and right | Chat defaults to one column. Turn context and document preview share a single optional right panel. |

## Home is the empty state of New chat

1. Focus the single composer for typing, pasting and dropping materials. Show the current pose and a short greeting above it. Home has no sidebar entry or separate conversation.
2. Offer at most one explicit unfinished item in the current space, such as “We still need a place to stay on the coast.” Allow dismissal and disabling. Leave the space empty if nothing qualifies. Skip daily briefings.
3. “Continue” opens the original thread and preserves the unsent new draft. Sending directly starts a fresh thread. The suggestion itself stays out of the request. Collapse the greeting and large character on the first message while keeping the composer in place. Cancellation or failure leaves the draft editable. Retry in the same thread.

### Chat: Agent trace, quiet notices and inline approvals

Keep everyday conversation in a focused single column rather than forcing a permanent `.md` split-screen:

1. **Collapsible execution trace (Tool & Memory Trace)**: Simple questions add no extra panel. For complex multi-step retrieval, show lightweight live step status above the reply (e.g. “Searching original chats” → “Checking manual”) with a **Stop** button, and surface `found` / `read` / `authorized` / `sent` / `cited` provenance, applicability time, and any unchecked or unknown items once settled. Stopping cancels further lookups and discards late results; removing an auto-matched reference also drops any derived summary that relied solely on it.
2. **Quiet notices for automatic memory & local Wiki**: When Pudding records a memory or updates its local Wiki, attach a subtle non-blocking strip below the reply with “Inspect / Correct” (jumps to Memory) or “View doc / Undo”. Ambiguous targets (e.g., two similarly named items or projects) prompt a concise disambiguation choice instead of silently overwriting either target; in-turn scope corrections narrow the current query without permanently merging entities.
3. **Inline approval cards (Human-in-the-loop)**: Shown only for automatically matched local sources sent to cloud models, *outbound* external Agent delegation (V0.6+, e.g., sending a task to Codex), or writes to external apps (calendar/repos). Display target tool, scope and payload/diff preview; approval transitions the card in place into a background progress state and surfaces the returned draft on completion. *Inbound* local MCP sharing (`pudding-mcp`) is managed separately per project under Settings.

### Skip recording and inspect turn context

“Don’t record this turn” beside the composer skips rule and model extraction. Later extraction must also exclude this message from history. Retries keep the choice. The next new message restores the previous setting. Explain “Chat history is saved. Allowed memories remain available. Sending permissions stay the same.” Evaluate fully temporary chats separately.

Show separate notices when applicable, such as “2 memories sent to model” and “Coast trip updated · View / Undo”. Open turn context for details.

| Section | Evidence |
| --- | --- |
| Sent to model | Show the sources and versions actually sent with this request, grouped by authority role (**My decision / memory**, **Wiki notes**, **Original passage / chat**) with independent source/edit jumps so manual excerpts are never confused with user rationale. Distinguish `found`, `read`, `authorized`, `sent`, and `cited` states; mark citations only when explicitly attributed in the reply. Exclude canceled sends, removed references and local-only answers. |
| Local only | Distinguish sources used in a direct local answer from other related results. Expanding these never sends them. |
| Unchecked or unknown | Explicitly list items left unverified when retrieval reaches a budget/timeout limit or finds no supporting evidence (never presenting “not found” as “never happened”). |
| Memory changes | Separate additions, updates and pending suggestions. Offer original text, correction or undo as applicable. |

Clear stale focus and ignore late updates when switching turns or chats. Label unavailable versions without substituting current text. Never reconstruct forgotten content from the panel.

**P1 exploration**: Validate lists first, then try a one-hop graph with about 5–8 nodes. Hover or keyboard focus highlights sources and relations together. Select for details and press Escape to return. Update layout only when a turn settles.

### Library: two-layer isolation (Local Wiki + Read-only Sources)

Split the sidebar list into two explicit sections:

1. **Pudding Local Wiki (auto-maintained)**: Pudding organizes topics, maintains backlinks and appends key takeaways. Clearly separate confirmed text, model suggestions (pending adoption) and external concurrent conflicts (preserving both versions). Continuous maintenance surfaces quiet indicators (“Source updated”, “1 item needs review”) opening a targeted paragraph diff with supporting source excerpts, distinguishing “source updated”, “source conflict”, and “missing evidence”. Users can Accept, Edit, Defer, or Dismiss (suppressing repeated prompts for the same object, issue type, and evidence version). Manually edited paragraphs are never overwritten automatically; if a user edits a page while a maintenance draft is open, a base-version conflict preserves the latest edit and recomputes the local diff (or shows both versions side by side if still conflicting). Deleting or withdrawing a source displays an explicit “Source deleted / withdrawn” marker without restoring text from cache, keeping independent manual paragraphs intact.
2. **Read-only Sources (never modified)**: Holds uploaded PDFs, docs, screenshots, imported external Agent sessions and mounted Obsidian originals. Displays an explicit read-only banner with a one-click “Distill into local Wiki” action. Mounted Obsidian vaults also offer an explicit, isolated `Pudding/` export action that skips externally edited files on conflict and supports one-click undo for unmodified exports.

### Memory list and history

Open a searchable list of memories and sources. Filter by ongoing, pending, recently changed, type, or dynamic topic/entity. Show a “Why is this grouped here?” provenance cue and reversible controls to rename, ungroup, split/correct entities, or dismiss groupings (removing a topic never deletes underlying facts). All management actions work without a graph.

- **Details** show the effective value, scope, applicability conditions (e.g., production vs. local), entity identity (distinguishing concept, product model, and personal instance), dates, open-issue status, and confirmation first. Offer correction, rescheduling, undo and forgetting. Below, show changes newest first with time, before and after, and the original statement or manual action. Exclude old versions from ordinary recall.
- **Pending** compares claims and evidence side by side, including conflicts, duplicate candidates, ambiguous-target disambiguation prompts, and external MCP suggestions (tagged with client label and operation ID). Extraction cannot silently replace confirmed or edited content. Flag significant schedule changes, lasting preference changes or unclear ownership. Allow accepting a replacement (`replace`), an edited merge, keeping both or dismissing the suggestion, with undo from Details. Keep routine notices quiet and pending suggestions out of ordinary recall.
- **Forget** explains the impact first. Clear memory text, recoverable history, links and derived prompts, then recompute the pose. Preserve original chats, independent notes and read-only sources.

**V0.6+ exploration**: Share search, filters and selection between the global map and list. Show topics at a distance and events with immediate neighbors up close. Label inferred and confirmed links in words. Test cross-topic lookup with 200 synthetic memories before expanding scope.

### Local MCP connections (Agent Harnesses)

Manage *inbound* local MCP access (`pudding-mcp`) per project under **Settings → Local MCP connections**:

- **Per-project authorization**: Choose a client preset (Codex, Claude Code, or Cursor) or use **Copy configuration** for other stdio MCP-compatible Agent Harnesses. Grant read access and suggestion submission separately; new projects share nothing by default.
- **Explicit item-level sharing**: Check individual confirmed memories and indexed documents to expose. Device-only content and mounted folders are excluded; editing a shared memory clears its share and indicates it must be re-shared intentionally.
- **Review & instant revoke**: External `store_memory` suggestions land in **Memory → Pending** and stay out of ordinary recall and shared results until confirmed. **Revoke** disables the token on the next call and reminds the user to remove the inactive client entry separately.

### Resizing and accessibility

Default to a ~210 px sidebar and ~32% (or 350–420 px) right panel with drag and keyboard divider support. Narrow windows turn the right panel into a temporary drawer first, then collapse the sidebar, returning focus to the trigger on close. Reduced motion disables breathing and transition animations while keeping clear static poses and text labels.

## When the character changes (6-state layered SVG state machine)

Lock the body silhouette, gradients and stroke style from [pudding.svg](../../apps/desktop/web/companion/pudding.svg) and switch between 6 layered vector poses driven directly by Agent state:

| Pose | Trigger | User control |
| --- | --- | --- |
| `working` (headphones) | Multi-step local retrieval, long background tool, or delegated external Agent run | Monitor progress or stop/cancel from status strip |
| `writing` (pencil & notebook) | Wiki distillation or continuous local Wiki maintenance | Restores previous theme when done; supports undo |
| `waiting` (raised hand + indicator) | Pending outbound/delegation approval, ambiguous-target clarification, or new observation clue | Inspect and approve/decline/clarify; dismissed clues stay quiet |
| `trip` / `study` (map / book & glasses) | Active travel or study memory event | Click “Why?” to inspect source, date and reschedule or forget |
| `idle` (resting) | No active background run, pending approval or life theme | Click anytime for quick chat |

Priority order: **hidden/paused > working (`working`) > writing (`writing`) > awaiting user (`waiting`) > pinned/latest active life theme (`trip`/`study`) > idle (`idle`)**. Long-tail life themes later generate scoped prop SVG patches matching the palette and anchor slots, cached locally.

## Visual style and early concept references

Use warm white surfaces (`#FDFBF7` / `#F5F2EC`), dark charcoal ink (`#1F1B16`) and restrained caramel accents (`#C8741E`). Avoid pill clutter; rely on whitespace, 1px warm hairlines and crisp typography for a native macOS feel.

Below are early exam-week static concepts preserved for historical layout comparison (exercises are illustrative only; teaching widgets are out of scope):

### Historical concept · Retired standalone Home design

![Home · Suggested next steps](../visuals/exam-week/01-home-suggestions.png)

### Chat, first turn · Exam date

![Chat, first turn · Exam date](../visuals/exam-week/02a-chat-exam.png)

### Chat, second turn · Review notes and conditional probability

![Chat, second turn · Review notes and conditional probability](../visuals/exam-week/02b-chat-review.png)

### Notes · Edit and compare with the original conversation

![Notes · Edit and compare with the original conversation](../visuals/exam-week/03-note.png)

### Memory · Trace an exam to its chat, notes and tasks

![Memory · Trace an exam to its chat, notes and tasks](../visuals/exam-week/04-memory-graph.png)

[List view](../visuals/exam-week/04-memory.png)

### Tasks · Review the exact text destined for Codex

![Tasks · Review the exact text destined for Codex](../visuals/exam-week/05-task.png)

### Desktop companion · Start practicing or defer

![Desktop companion · Start practicing or defer](../visuals/exam-week/06-desktop.png)
