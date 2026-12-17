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

## Second step · Core local memory & living Wiki experience (V0.3–V0.5 core polish)

Prioritize making trustworthy local memory, non-destructive living Wiki maintenance, and reliable multi-model chat solid enough for daily use before introducing heavy system permissions or external delegation.

| Scenario | Acceptance |
| --- | --- |
| Live cloud inference & outbound audit | Verify live streaming for OpenAI, DeepSeek and custom endpoints. Send ordinary messages and manual references in one action. When optional automatic retrieval finds sources, review the destination and contents inline, cancel or send without references. Support Keychain and session-only credentials. |
| Independent sessions & 3 structured memory types | Collapsible “Recent chats” and New chat keep topics separate. Reliably extract **project decisions, events/tasks, and personal preferences** with quiet inline notices; a fresh chat recalls them across sessions with exact source jump-back, rescheduling and forgetting in a clear list view (forgetting preserves original chats and independent notes). |
| Universal quick capture (URLs / files / chats) & two-layer library | Paste web URLs for safe local text capture, drop PDFs, Markdown and screenshots directly from quick chat or Documents, and distill multi-turn chats into notes/Wiki. Originals remain strictly read-only; Pudding maintains its local Wiki with quiet notices, one-click undo and conflict diff recovery. Obsidian read-only mount and isolated `Pudding/` writes remain optional interoperability. |
| Hybrid retrieval & cross-session Q&A | Answer “why did we decide X / what did that saved article say / what is still open” using chat history, memories and read-only sources with explicit citations and original URLs; list turn citations and linked documents clearly in the right panel. |
| 6-state layered SVG, zero-config onboarding & open-source release | Lock the base chassis and drive `working`, `writing`, `waiting`, `trip`, `study`, and `idle` poses by priority, with static poses and text labels under reduced motion. Provide a one-click sample pack for 30-second onboarding, bilingual EN/ZH switching without data loss, backup/restore, a standalone macOS `.dmg` release and a README with a 15-second demo GIF. |

## Third step · Expand after the core loop is proven (V0.6+ deferred for evaluation)

Only invest in the following capabilities once the second-step core loop is validated in daily use:

1. **Plugin-free lightweight desktop awareness (off by default)**: Per-source macOS native access to active page titles/URLs, editor projects or error clipboards (never page bodies), with immediate queue clearing on revocation. Deferred to avoid intrusive early permission prompts.
2. **External Agent delegation & background follow-up (Codex first)**: Inline approval cards showing target tool, scope and payload preview, background execution returning reviewable drafts, and graceful “Opened” degradation for launch-only tools.
3. **Interactive memory association graph & memory-driven reminders**: Add cross-event graph exploration and light reminders (pre-exam review, trip checklists) once list views and retrieval are already reliable.

## Deferred (V2 and later)

Optional browser clipper extension (for full-page capture into read-only sources), cached LLM-generated prop SVG patches for long-tail themes, broader tool/MCP orchestration, generated Web UI, teaching widgets, complex Cron builders, gamification, 3D assets, library-wide graph visualization and multi-device sync. Capture idle CPU, memory, model request counts and time-to-first-response baselines before setting performance budgets.
