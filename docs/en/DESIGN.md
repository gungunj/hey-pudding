# Interaction design

[简体中文](../zh-CN/DESIGN.md) · [Overview](../../README.md)

Desktop capture and main-window depth coexist. The layout, Agent flow and layered character rules below guide the prototype and V1 implementation.

## Three entry points, one character and state machine

| Surface | User goal | Interaction |
| --- | --- | --- |
| Desktop companion | Quick chat, drag-and-drop screenshots/PDFs, light reminders | Floats on the desktop, drags to reposition, accepts dropped files directly. Click opens a quiet card; Escape dismisses and restores focus. Supports keyboard access, pause and hide. |
| Home | Read Pudding’s briefing, resolve pending items, pick up work | Centers the character with a “Why?” status explanation, lists pending observation clues, approvals and active themes, and provides a multimodal drop composer. No graph on Home. |
| Main window workspace | Multi-turn Agent collaboration, Wiki review, memory exploration | Minimal left navigation, focused center view (Chat / Library / Memory / Capabilities & Privacy), and a single-slot right panel on demand for Memory linkage or Document preview. Narrow windows convert sidebars into drawers. |

Preserve drafts, document selection and scroll position across views. Background completions and automatic memory updates never steal focus.

## Main window layout: clear hierarchy in a minimal sidebar

Keep an adjustable, collapsible left sidebar, a focused central canvas and a single-slot right context panel. Separate **fixed primary navigation** from the **collapsible recent conversation list** so long histories never push core destinations off screen:

| Position | Design behavior |
| --- | --- |
| Top left | Live Pudding avatar (reflecting real-time state), name and live status subtitle (e.g. “Map mode”, “Codex running”, “1 item waiting”). |
| Primary navigation (4 fixed items) | `Home`, `Library`, `Memory`, `Capabilities & Privacy`. |
| Middle left (collapsible, independent scroll) | `▾ Recent chats` with `+` New chat beside it. Uses a lighter secondary row style without repetitive icons, showing timestamp or a subtle status indicator (caramel dot for pending approval, pulsing green dot for background execution). |
| Bottom left (pinned) | Mini background progress strip (visible only while running), Desktop companion preview/toggle, language and settings. |
| Center | Home shows the character, briefing and drop composer; Chat stays clean single-column by default; Library and Memory use clear list/graph and detail panes. |
| Right (single slot, on demand) | In Chat, show either “Turn memory linkage + citations” or a “Linked document / draft drawer”. Never add a fourth column. |

### Chat: Agent trace, quiet notices and inline approvals

Keep everyday conversation in a focused single column rather than forcing a permanent `.md` split-screen:

1. **Collapsible execution trace (Tool & Memory Trace)**: Show concise steps above each reply (e.g. “Read local memory → Search read-only PDF → Auto-update local Wiki”) so users can see what the Agent actually did.
2. **Quiet notices for automatic memory & local Wiki**: When Pudding records a memory or updates its local Wiki, attach a subtle non-blocking strip below the reply with “Inspect / Correct” (jumps to Memory) or “View doc / Undo”.
3. **Inline approval cards (Human-in-the-loop)**: Shown only for automatically matched local sources sent to cloud models, external Agent delegation (such as Codex) or writes to external apps (calendar/repos). Display target tool, scope and payload/diff preview; approval transitions the card in place into a background progress state and surfaces the returned draft on completion.

### Right chat panel: live memory linkage and citations

Render a position-stable local relation graph that shifts focus smoothly on stable turn changes, never per streamed token:

- Clicking different turns or shifting topics moves highlight emphasis smoothly (e.g. from “Coast Weekend ↔ Route Note” to “API Refactor ↔ Codex”) while dimming unrelated nodes.
- List “Turn citations” separately below to distinguish “topical relevance” from “sources actually sent to the model”.
- Clicking a node opens its linked document in the same right slot. Switching chats clears old focus and drops late updates from previous turns. Keep Home free of graphs.

### Library: two-layer isolation (Local Wiki + Read-only Sources)

Split the sidebar list into two explicit sections:

1. **Pudding Local Wiki (auto-maintained)**: Pudding organizes topics, maintains backlinks and appends key takeaways. Clearly separate confirmed text, model suggestions (pending adoption) and external concurrent conflicts (preserving both versions).
2. **Read-only Sources (never modified)**: Holds uploaded PDFs, docs, screenshots, imported external Agent sessions and mounted Obsidian originals. Displays an explicit read-only banner with a one-click “Distill into local Wiki” action.

### Memory: interactive association network

Default to the **Memory relation graph** (sharing selection with list view):

- Display events, linked notes, source quotes, core concepts, delegated tasks and **cross-event links** (such as `Probability Exam Dec 18` — “Post-exam getaway” — `Coast Weekend Dec 19`).
- Selecting any node highlights its direct edges and neighbors while dimming unrelated nodes; the inspector lists source quotes, one-hop neighbors (clickable to traverse) and actions (reschedule, pin theme, forget).
- Forgetting an event removes its active edges and theme prompts live on the canvas while keeping independent notes, original chats and read-only sources intact.

### Resizing and accessibility

Default to a ~210 px sidebar and ~32% (or 350–420 px) right panel with drag and keyboard divider support. Narrow windows turn the right panel into a temporary drawer first, then collapse the sidebar, returning focus to the trigger on close. Reduced motion disables breathing and transition animations while keeping clear static poses and text labels.

## When the character changes (6-state layered SVG state machine)

Lock the body silhouette, gradients and stroke style from [pudding.svg](../../src/companion/pudding.svg) and switch between 6 layered vector poses driven directly by Agent state:

| Pose | Trigger | User control |
| --- | --- | --- |
| `working` (headphones) | Delegated external Agent (e.g. Codex) or long tool running in background | Monitor progress or cancel from status strip |
| `writing` (pencil & notebook) | Automatically updating or distilling the local Wiki | Restores previous theme when done; supports undo |
| `waiting` (raised hand + indicator) | Pending outbound/delegation approval or new observation clue | Inspect and approve/decline; dismissed clues stay quiet |
| `trip` / `study` (map / book & glasses) | Active travel or study memory event | Click “Why?” to inspect source, date and reschedule or forget |
| `idle` (resting) | No active background run, pending approval or life theme | Click anytime for quick chat |

Priority order: **hidden/paused > working (`working`) > writing (`writing`) > awaiting user (`waiting`) > pinned/latest active life theme (`trip`/`study`) > idle (`idle`)**. Long-tail life themes later generate scoped prop SVG patches matching the palette and anchor slots, cached locally.

## Visual style and early concept references

Use warm white surfaces (`#FDFBF7` / `#F5F2EC`), dark charcoal ink (`#1F1B16`) and restrained caramel accents (`#C8741E`). Avoid pill clutter; rely on whitespace, 1px warm hairlines and crisp typography for a native macOS feel.

Below are early exam-week static concepts preserved for historical layout comparison (exercises are illustrative only; teaching widgets are out of scope):

### Home · Suggested next steps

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
