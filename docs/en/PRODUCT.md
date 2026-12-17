# Product direction and decisions

[简体中文](../zh-CN/PRODUCT.md) · [Overview](../../README.md)

2026-12-17 · Product positioning refined (low-friction open-source desktop AI companion, no external app lock-in)

People save web links, screenshots and PDFs every day and discuss projects across many AI chats. Two weeks later, recovering a decision or reference often means digging through bookmarks and old threads. Pudding is a **low-friction, local-first open-source desktop AI companion** that stays quietly on your desktop with 6 state-driven poses. Drop in **URLs, screenshots, PDFs, quick thoughts or multi-turn chats**—Pudding organizes them into a traceable local Wiki and memory you can query in any future chat, **without requiring Obsidian or any external note app**.

## Agreed direction

| Decision | Effect on the experience |
| --- | --- |
| Desktop capture, low-friction universal inbox | Use the desktop companion for quick chat, pasting web URLs, dropping screenshots/PDFs and jotting quick notes; open the main window for approvals, Wiki editing and memory review. |
| Ready in 30 seconds, zero external lock-in | Built for open-source users and daily self-use without requiring Obsidian or multiple API keys up front. Includes a one-click removable sample pack so newcomers can experience poses, cross-chat recall and citations immediately. |
| Independent sessions, shared memory and knowledge | Recent conversations stay separate by topic without cross-talk, while every new chat shares the same global memory and local Wiki—solving the “abandoned bookmark graveyard” problem. |
| Automatic memory with non-intrusive correction | Extract events, project decisions and personal preferences automatically. Show a quiet inline notice without blocking the flow, with one-click review, rescheduling or forgetting in Memory. |
| Two-layer library: read-only sources + Pudding-maintained local Wiki | Captured web snapshots, uploaded PDFs/docs/screenshots and distilled chats stay strictly read-only. Pudding maintains only its own local Wiki with topics and links. Obsidian read-only mount and scoped `Pudding/` export remain **optional interoperability**, never a prerequisite. |
| Tiered permissions and one-step sending | Send authorizes ordinary chat and manual references. Cloud automatic retrieval is opt-in and requires inline review of matched sources. External delegation and writes require separate approval. Keep local retrieval, memory and Wiki updates traceable and reversible. |
| Consent-based awareness, plugin-free lightweight V1 | Observation starts disabled and is enabled per source; revoking clears queued clues immediately. V1 uses native macOS APIs to read active app/page titles, URLs, editor projects and error clipboards without reading page bodies; V2 adds an optional browser clipper extension. |
| Background tracking and memory-driven light reminders | Follow asynchronous delegated runs (such as Codex) in the background with quiet completion updates, plus memory-driven reminders (pre-exam review, trip checklists, daily briefs) without stealing focus. |
| Pure state- and theme-driven character expression | No gamified leveling or cosmetics store. Lock the character chassis and drive 6 layered SVG poses from real Agent states and life themes; explore cached generated prop patches for long-tail themes later. |
| Design for multiple languages | Handle interface text, character voice, model output and source languages independently. |

## Conversation and companionship

Use natural language by default, with Markdown, images and files where helpful. Conversations display a collapsible Agent execution trace and inline approval cards for external actions. The right panel opens on demand for local memory highlights with separate citations, or slides out a linked document drawer. Defer generated Web UI, teaching widgets, complex Cron dashboards and gamification.

## One event, three records + read-only sources

Say “I’m thinking of going to the coast this weekend, route undecided” and drop in `east-coast-guide.pdf`.

- **Original message (Chat)**: stays in the conversation as provenance.
- **Read-only source (Sources)**: the uploaded PDF is indexed locally and never modified by Pudding.
- **Memory**: Pudding automatically records the time-bounded trip event, switches to the map pose, tracks cross-event links (such as an exam the day before), and retires prompts when the trip ends or is forgotten.
- **Local Wiki (Library)**: Pudding distills route points into the editable `Coast Weekend Route` note with backlinks and citations. Model proposals such as an early train stay marked as suggestions until adopted. Ending or forgetting the event leaves the note intact.

## Open questions

- Can a first-time user downloading the open-source app understand its core value within 30 seconds with zero setup (quick capture → character pose update → next-day cited recall)?
- Can people immediately read the 6 layered poses (idle, map, study, working, waiting, writing) and correct any mistaken state effortlessly?
- In a fresh session tomorrow, can they recover unresolved decisions, saved links and original messages without restating background?
- Do quiet inline notices and one-click undo feel trustworthy enough for automatic memory and local Wiki updates?

Release milestones and implementation boundaries continue to be validated. The [MVP plan](MVP.md) records the staged acceptance order.
