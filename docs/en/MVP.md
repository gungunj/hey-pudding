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
| Separate chats and lasting memory | Test automatic extraction, quiet notices and cross-chat recall with decisions, events and preferences. The default list supports search, evidence, correction, rescheduling and forgetting. |
| Universal quick capture (URLs / files / chats) & two-layer library | Paste web URLs for safe local text capture, drop PDFs, Markdown and screenshots directly from quick chat or Documents, and distill multi-turn chats into notes/Wiki. Originals remain strictly read-only; Pudding maintains its local Wiki with quiet notices, one-click undo and conflict diff recovery. Obsidian read-only mount and isolated `Pudding/` writes remain optional interoperability. |
| Hybrid retrieval and cross-chat questions | Answer questions about decisions, saved materials and open issues from allowed chats, memories and read-only sources. Link to originals. A recorded choice alone cannot establish why it was made. |
| 6-state layered SVG, zero-config onboarding & open-source release | Lock the base chassis and drive `working`, `writing`, `waiting`, `trip`, `study`, and `idle` poses by priority, with static poses and text labels under reduced motion. Provide a one-click sample pack for 30-second onboarding, bilingual EN/ZH switching without data loss, backup/restore, a standalone macOS `.dmg` release and a README with a 15-second demo GIF. |

### P0 · One entry and trustworthy memory

These are acceptance targets for [interaction design](DESIGN.md). See [progress](PROGRESS.md) for delivery status. Run in English and Chinese with observation off, using a synthetic exam, coastal trip and guide PDF. Ordinary chat must work with a nonempty review queue.

| ID | Action | Pass condition |
| --- | --- | --- |
| C01 | On first launch, drop a guide and send. Expand quick chat into the main window | No standalone Home. One composer becomes an active thread in place. Expansion keeps thread, draft and attachments. Retry creates no duplicate thread. |
| C02 | With lodging unresolved, separately try sending directly, continuing and hiding the suggestion | Direct send starts fresh without attaching the hint. Continue opens the original thread and keeps the new draft. Disabling hides hints. Reopening restores the last available thread. |
| M01 | Record a Friday exam, weekend trip and unresolved lodging. Restart tomorrow and ask in a new chat what remains open after the exam | Recover the unresolved lodging question and jump to the original statement without repeating context. |
| M02 | Compare a local answer, sending after removing a reference and sending with sources. Revisit after rescheduling | Distinguish local matches, actual sends, explicit citations and new writes. Removed items never count as sent. Show the historical version or mark it unavailable. |
| M03 | Postpone the trip a week, restart and ask for dates | Answer with new dates only. History shows old and new dates, time and source. |
| M04 | Confirm a general preference for driving, then say “Train this time” | Update this trip. Driving still applies to another trip. |
| M05 | Extract a conflict with a manually confirmed preference, then explicitly accept the change | Keep the original active and exclude the candidate from ordinary recall until acceptance. The new value takes effect with traceable history and undo. |
| M06 | Skip recording, retry, then send another message normally | Keep chat history and outbound approvals. Rules, model extraction and later history processing never record the skipped turn. Restore prior settings on the next message. |
| M07 | Forget the trip and restart | Ordinary recall, history, links, pose and prompts no longer reveal the memory. Preserve original chat, independent notes and read-only PDF. |
| M08 | Switch to an unrelated project and simulate a late response from the previous chat | Exclude irrelevant preferences, restricted content from other spaces and pending suggestions. No stale panel results. |

**Trial targets**: Complete the flows by keyboard with readable states under reduced motion. Test list lookup with 200 synthetic memories. Aim for two clicks from reply to source and three main actions for a simple correction. Record results before tuning thresholds. Trial the P1 local graph after list validation, independently of P0 acceptance.

## Third step · Expand after the core loop is proven (V0.6+ deferred for evaluation)

Only invest in the following capabilities once the second-step core loop is validated in daily use:

1. **Plugin-free lightweight desktop awareness (off by default)**: Per-source macOS native access to active page titles/URLs, editor projects or error clipboards (never page bodies), with immediate queue clearing on revocation. Deferred to avoid intrusive early permission prompts.
2. **External Agent delegation & background follow-up (Codex first)**: Inline approval cards showing target tool, scope and payload preview, background execution returning reviewable drafts, and graceful “Opened” degradation for launch-only tools.
3. **Global memory map and reminders**: Once list and retrieval are reliable, evaluate cross-event exploration and opt-in exam or trip reminders.

## Deferred (V2 and later)

Optional browser clipper extension (for full-page capture into read-only sources), cached LLM-generated prop SVG patches for long-tail themes, broader tool/MCP orchestration, generated Web UI, teaching widgets, complex Cron builders, gamification, 3D assets, library-wide graph visualization and multi-device sync. Capture idle CPU, memory, model request counts and time-to-first-response baselines before setting performance budgets.
