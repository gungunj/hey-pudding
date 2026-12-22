# Product direction and decisions

[简体中文](../zh-CN/PRODUCT.md) · [Overview](../../README.md)

2026-12-21 · Agreed direction. See [progress](PROGRESS.md) for delivery status and [memory & Wiki architecture](MEMORY_ARCHITECTURE.md) for the v4 proposal.

People save web links, screenshots and PDFs every day and discuss projects across many AI chats. Two weeks later, recovering a decision or reference often means digging through bookmarks and old threads. Pudding is a **low-friction, local-first open-source desktop AI companion** that stays quietly on your desktop with 6 state-driven poses. Drop in **URLs, screenshots, PDFs, quick thoughts or multi-turn chats**—Pudding organizes them into a traceable local Wiki and memory you can query in any future chat, **without requiring Obsidian or any external note app**.

## Agreed direction

| Decision | Effect on the experience |
| --- | --- |
| Desktop capture, low-friction universal inbox | Use the desktop companion for quick chat, pasting web URLs, dropping screenshots/PDFs and jotting quick notes; open the main window for approvals, Wiki editing and memory review. |
| Ready in 30 seconds, zero external lock-in | Built for open-source users and daily self-use without requiring Obsidian or multiple API keys up front. Includes a one-click removable sample pack so newcomers can experience poses, cross-chat recall and citations immediately. |
| Open local MCP hub for Agent Harnesses | Expose explicitly shared project memories and indexed documents over the local stdio MCP server (`pudding-mcp`) to Codex, Claude Code, Cursor, and other MCP-compatible Agent Harnesses with zero cloud relay. External suggestions enter Pending review and never bypass user approval. |
| Chat is the main entry | The companion stays available on the desktop. The main window opens directly into Chat (restoring the last thread or starting a new chat empty state), with no standalone home page. Start a fresh topic by typing or explicitly resume the original thread. |
| Separate chats, shared knowledge within scope | Each chat owns its messages and draft. A new chat recalls only relevant, active memories and sources allowed by the current space and permissions. |
| Automatic memory with non-intrusive correction | Extract events, project decisions, states/open issues, and personal preferences dynamically across domains. Show a quiet inline notice without blocking the flow, with one-click review, rescheduling or forgetting in Memory. |
| Domain-agnostic, dynamic memory | No hardcoded business scenario categories. Pudding captures claims, entities, and topics across engineering, study, research, hobbies, family, and travel without dedicated per-domain modules. Classification mistakes never lose facts or change permissions. |
| Evidence-grounded, epistemically honest recall | Distinguish user statements, third-party suggestions, assistant proposals, source assertions, and derived inferences. Separate temporary requests, conditional decisions (e.g., prod vs. local), progress vs. open issues, and lasting preferences. When no rationale is recorded for a decision, state that it is unknown rather than guessing from manuals. |
| Two-layer library: read-only sources + Pudding-maintained living Wiki | Captured web snapshots, uploaded PDFs/docs/screenshots and distilled chats stay strictly read-only. Memory, Wiki, and Sources share read-side semantic links while keeping independent lifecycles and write permissions. The living Wiki continuously checks for source updates, missing conditions, and conflicts, proposing targeted diffs without silently overwriting user-edited text. Obsidian read-only mount and scoped `Pudding/` export remain **optional interoperability**, never a prerequisite. |
| Bounded autonomous recall | For complex cross-session questions, Pudding may step through authorized memories, Wiki pages, original conversations, and read-only sources within explicit permission and budget limits, stopping when evidence suffices or stating what remains unverified. |
| Trust configured models | Saving and enabling a cloud model allows its provider to process relevant messages, memories and sources for enabled features without repeated review. New profiles default to automatic references and Wiki indexing. Users can switch each to manual. Scope isolation, source checks and no-record settings still apply. MCP sharing, external delegation and writes require independent authorization. |
| Consent-based awareness, deferred lightweight rollout | Observation starts disabled and is enabled per source; revoking clears queued clues immediately. Deferred to V0.6+ for evaluation: native macOS APIs would read only active app/page titles, URLs, editor projects and error clipboards without reading page bodies; an optional browser clipper extension stays deferred to V2+. |
| Quiet continuity | Offer at most one unfinished item. Let people dismiss it or disable suggestions. No daily brief by default. Evaluate background progress and opt-in reminders later. |
| Pure state- and theme-driven character expression | No gamified leveling or cosmetics store. Lock the character chassis and drive 6 layered SVG poses from real Agent states and life themes; explore cached generated prop patches for long-tail themes later. |
| Design for multiple languages | Handle interface text, character voice, model output and source languages independently. |

## How people control memory

- **Chat** handles questions, capture and approvals. Distinguish what went to the model, what stayed local and what Pudding recorded after answering. Skip automatic recording for one turn while keeping chat history and outbound rules unchanged.
- **Library** keeps original sources available for reading alongside the editable Wiki. People can check their own decisions against model suggestions.
- **Memory** opens to a searchable list of current conclusions, sources and changes. User confirmations and edits take precedence. Extraction can add evidence or propose a conflicting change. Inferences remain suggestions. Chat works without routine queue maintenance.

For someone who usually drives, taking the train this weekend applies only to that trip. Once they explicitly change their general preference, new chats use the new preference. Earlier versions remain available for review. Generated web interfaces, teaching widgets, complex schedules and gamification remain deferred. See [interaction design](DESIGN.md).

## One event, three records + read-only sources

Say “I’m thinking of going to the coast this weekend, route undecided” and drop in `east-coast-guide.pdf`.

- **Original message (Chat)**: stays in the conversation as provenance.
- **Read-only source (Sources)**: the uploaded PDF is indexed locally and never modified by Pudding.
- **Memory**: Once dates are confirmed, the trip activates the map pose. Rescheduling updates the plan. Ending or forgetting clears its theme and prompts.
- **Local Wiki (Library)**: Pudding distills route points into the editable `Coast Weekend Route` note with backlinks and citations. Model proposals such as an early train stay marked as suggestions until adopted. Ending or forgetting the event leaves the note intact.

The same separation applies to non-travel domains: in an engineering decision paired with a technical manual and a living Wiki page, the manual describes what the technology supports, the Wiki organizes notes and flags omitted conditions or version changes, and only the user's own statement establishes *why* the team chose it.

## Open questions

- Can a first-time user downloading the open-source app understand its core value within 30 seconds with zero setup (quick capture → character pose update → next-day cited recall)?
- Can people immediately read the 6 layered poses (idle, map, study, working, waiting, writing) and correct any mistaken state effortlessly?
- In a fresh session tomorrow, can they recover unresolved decisions, saved links and original messages without restating background?
- Do quiet inline notices and one-click undo feel trustworthy enough for automatic memory and local Wiki updates?

Release milestones and implementation boundaries continue to be validated. The [MVP plan](MVP.md) records the staged acceptance order.
