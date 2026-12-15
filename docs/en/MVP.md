# MVP scope and acceptance

[简体中文](../zh-CN/MVP.md) · [Overview](../../README.md)

Proposal · Ship in demonstrable increments. Validate desktop companionship, next-day continuity and local Wiki trust before expanding integrations and generated props.

## First demo · Pick up yesterday’s conversation (V0.2 baseline verified)

Verify desktop companionship on one Mac with observation off, idle and map poses, one correctable local event memory and its original conversation.

| Action | Expected result |
| --- | --- |
| Start Pudding while coding and skip optional permissions | No stolen focus. Drag, hide and restore it. Click to chat. Escape returns focus to the editor. |
| Say “I’m thinking of going to the coast this weekend. The route is undecided” and confirm dates | Pudding opens a map. The event links to the message. The route remains undecided. |
| Restart, advance to tomorrow and ask in a new chat “What did we leave open yesterday?” | Pudding recalls the route and offers the original chat. No repeated background or automatic tasks. |
| Say “I was looking it up for a friend” or advance past the trip | The theme and prompts clear and stay cleared after restart. The original chat remains. |
| Discuss a project color palette without mentioning travel | Chat works without triggering travel or a specialized interface. Timeouts preserve input. |

## Second step · Core desktop Agent experience (V1 core)

| Scenario | Acceptance |
| --- | --- |
| Independent sessions & shared memory | Collapsible “Recent chats” and New chat in the sidebar keep topics separate. Events, project context and preferences are extracted automatically with quiet inline notices; a brand-new chat recalls yesterday’s memory across sessions, and users can inspect, reschedule or forget anytime in Memory. |
| Interactive memory associations | Memory defaults to a local association graph (including cross-event links). Selecting any node highlights its direct edges and dims unrelated nodes; forgetting disconnects its edges live while preserving independent notes and chats. The right chat panel shifts highlights smoothly by turn and lists turn citations separately. |
| Two-layer library (read-only sources + local Wiki) | Support uploading/dropping PDFs, Markdown, screenshots and authorized external Agent sessions as **strictly read-only sources** that Pudding never modifies. Pudding auto-maintains its local Wiki (or an approved `Pudding/` folder in Obsidian) with quiet notices and one-click undo, separating facts, suggestions and concurrent conflicts. |
| 6-state layered SVG character | Lock the base chassis and drive `working` (headphones), `writing` (notebook & pencil), `waiting` (raised hand), `trip` (map), `study` (book & glasses) and `idle` poses by priority. Reduced motion switches immediately to still poses with text labels. |
| V1 plugin-free lightweight awareness | Observation starts off. Grant per-source macOS native access to active page titles/URLs, editor projects or error clipboards (never page bodies). Clues surface quietly in Home or the desktop companion; revoking clears queued clues immediately. |
| Languages | Run core flows in both English and Simplified Chinese. Switching interface language preserves notes, read-only sources, memories and citations. |

## Third step · External Agent delegation & background follow-up (Codex first)

1. **Tiered permissions & inline approval**: Select a discussion excerpt or drop an error screenshot and ask an external tool (evaluating Codex first) for implementation steps or a minimal fix. Show target tool, permission scope and payload preview inline before sending; cancellation sends nothing.
2. **Background execution & result draft**: Approved delegations run in the background (`working` pose, live indicator on the matching sidebar chat, zero focus stealing) and return a reviewable draft before writing to the local Wiki.
3. **Graceful degradation & memory-driven light reminders**: Record launch, submission, progress and result capabilities separately; launch-only tools show “Opened” with manual import. Validate memory-driven light reminders (pre-exam review, trip checklist).

## Deferred (V2 and later)

Optional browser clipper extension (for full-page capture into read-only sources), cached LLM-generated prop SVG patches for long-tail themes, broader tool/MCP orchestration, generated Web UI, teaching widgets, complex Cron builders, gamification, 3D assets, library-wide graph visualization and multi-device sync. Capture idle CPU, memory, model request counts and time-to-first-response baselines before setting performance budgets.
