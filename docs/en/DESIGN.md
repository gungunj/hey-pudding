# Interaction design

[简体中文](../zh-CN/DESIGN.md) · [Overview](../../README.md)

Home and Workspace coexist. Layouts, movement and colors below are prototype proposals.

## Three entry points, one character

| Surface | User goal | Interaction |
| --- | --- | --- |
| Desktop companion | Capture a thought or ask a question | Click for quick chat, drag to move, Escape to dismiss and restore focus. Provide keyboard access, pause and hide. |
| Home | Pick up where you left off | Show the character, composer and suggested next steps. Offer “Talk about today” even with no history or permissions. |
| Workspace | Edit notes alongside their sources | Navigation on the left, editor in the center, optional chat and sources on the right. Use a drawer in narrow windows. |

Preserve drafts, document selection and scroll position across surfaces. Update background status without taking focus. For the first Home, use space and character movement. Defer room decoration and custom panes.

## Main window layout from the earlier Pudding client

Keep the adjustable navigation sidebar, central canvas and collapsible chat panel from the earlier desktop layout. Home and Workspace share this frame. Moving from chat to the library keeps navigation in place while the center and right panel follow the task.

| Position | Prototype behavior |
| --- | --- |
| Top left | Keep the avatar and name. Click to return Home. Show current activity below the name. Move model and connection controls to Settings. |
| Middle left | Retain collapsible Recent chats and Library groups with New chat beside the chat heading. Keep Memory and Tasks as navigation items. Scroll long lists independently. |
| Bottom left | Pin Settings so privacy and observation controls remain reachable even with a long history. |
| Center | Show the character and next steps on Home. Keep the message list and bottom composer in chat. Open the editor from the library list. |
| Right | In chat, stack the memory graph, reply citations and character in that order. Collapse the panel or hide just the character to make room for reading. |

### Memory graph in the right chat panel

Keep navigation on the left. The graph on the right highlights the current topic. The citations below list sources used for the reply. Highlighting indicates relevance alone and makes no claim about citation or disclosure to a model.

1. “When is my probability exam?” highlights the Friday exam.
2. A follow-up about a mistake dims the exam and highlights the review notebook, conditional probability and their existing edge. Preserve node positions across turns.
3. Update focus on a stable topic change for the active turn, never on each generated token. Emphasize one or two key nodes and clear emphasis when no match exists. Use outlines and bold labels alongside color. Switch immediately with reduced motion.

Inspect a node in the same panel. Closing details returns to the current turn. Never interrupt a note preview. Clear the graph on chat switches and ignore late highlights from previous chats or turns. Keep Home free of graphs.

### From chat to a note

| Action | Center | Right panel |
| --- | --- | --- |
| Choose “Resume studying” on Home | Reopen the last study note | Start closed. Open on source selection. |
| Ask about the exam in chat | Messages and composer | Exam highlighted in the graph, with citations and Pudding below |
| Select messages and choose “Save as note” | Keep the conversation and selection visible | Preview the draft in place with edit, save and discard controls |
| Choose “Open note” after saving | Open that note | Focus the source message and allow follow-up questions |

Discarding returns to the selection. Back from the note restores the chat, scroll position and unsent text. Show one panel at a time on the right to avoid adding a fourth column. Show the character once in the window, central on Home and smaller at the lower right in Workspace.

### Resizing

Start the prototype with the earlier layout’s regular 200 px sidebar and a chat panel using roughly 32% of the remaining width. Support drag and keyboard adjustment on both dividers. Protect the reading area and composer. As space runs out, turn the right panel into a temporary drawer first, then collapse navigation. Return focus to the trigger when the drawer closes. Restore the preferred widths and visibility when the window grows.

## Home suggests what to do next

Keep shortcuts on Home. Omit the graph and its preview link. Suggest up to two concrete next steps based on recent conversations, notes and unfinished work. “Retry yesterday’s dice problem” opens the question. “Plan day two in Tokyo” returns to the itinerary draft. Selection restores context without sending messages or starting external tasks. Hide the section when no suggestion fits.

## Explore relationships in Memory

Open Memory from the sidebar. Default to a local graph of sources, current effects and linked notes or tasks. Label each edge and include only explicit references or confirmed relationships. Selection updates the inspector with sources and actions. Graph and list share search, selection and keyboard access.

Editing the date updates the countdown and theme expiry. Forgetting the event removes its links and theme prompts while preserving independent chats, notes and tasks.

## When the character changes

| Trigger | Visible response | User control |
| --- | --- | --- |
| Tentative travel clue | Keep the current theme. Home may ask once. | Dismissing silences the same clue. |
| Confirmed trip or exam | Show a suitcase or book. | “Why?” reveals source, date and correction. |
| Drafting a note | Play a short writing action. | Restore the theme on cancellation or completion. |
| External task awaiting consent | Raise a hand with a text label. | Inspect or decline. Inaction sends nothing. |
| Event ends | Put the prop away. | Notes remain accessible. |

Priority runs from hidden or paused to awaiting input, working, life theme and idle. For overlapping events, prefer a pinned active theme, then the most recently confirmed active event. Allow a return to the default at any time.

## First visual review

Try warm white surfaces, dark text and a restrained caramel accent. Keep expression in the character and the editor quiet. Prototype idle, reading, map and writing poses. Reduced motion uses still poses and keeps labels.

Test idle behavior, quick chat and theme changes on a real desktop. Use a weekend trip and a project discussion to check whether people can resume a conversation or quiet the companion. Check keyboard focus, clipping, contrast and comprehension without animation in both languages at narrow widths.

## Layout reference · Early exam-week concepts

Use these frames to review character placement, columns and memory highlights. Exercises are sample content. Teaching widgets are out of scope.

These static Chinese mockups follow the second visual direction. Times, tasks and messages are illustrative. The last frame assumes the user approved delegation and the exercises were returned.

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
