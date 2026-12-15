# MVP scope and acceptance

[简体中文](../zh-CN/MVP.md) · [Overview](../../README.md)

Proposal · Build three demonstrable increments. Test whether people want to keep Pudding on their desktop before investing in more artwork and integrations.

## First demo · Pick up yesterday’s conversation

Try the companion on one Mac with observation off. Use idle and map poses, one correctable event and its original conversation. Test window behavior with fixtures, then connect one model for natural conversation and corrections.

| Action | Expected result |
| --- | --- |
| Start Pudding while coding and skip optional permissions | No stolen focus. Drag, hide and restore it. Click to chat. Escape returns focus to the editor. |
| Say “I’m thinking of going to the coast this weekend. The route is undecided” and confirm dates | Pudding opens a map. The event links to the message. The route remains undecided. |
| Restart, advance to tomorrow and ask in a new chat “What did we leave open yesterday?” | Pudding recalls the route and offers the original chat. No repeated background or automatic tasks. |
| Say “I was looking it up for a friend” or advance past the trip | The theme and prompts clear and stay cleared after restart. The original chat remains. |
| Discuss a project color palette without mentioning travel | Chat works without triggering travel or a specialized interface. Timeouts preserve input. |

Try it during two real workdays. Note what prompted voluntary use, interruptions and hiding. Check next-day continuity and willingness to keep it running before choosing what to refine.

## Second step · Extend the experience

| Scenario | Acceptance |
| --- | --- |
| Chat to notes | Turn a project discussion into a sourced Markdown draft. Update one note across sessions. Rejection preserves the file and retries avoid duplicates. |
| Travel and consent | Enable one activity source. Travel research yields at most a tentative clue. Confirmation enables the theme. Revocation stops new observations. |
| Home and Workspace | Home has no graph. Open a suggested draft, edit it, return Home and reopen it with edits intact. Chat remains available without suggestions. |
| Right chat panel | Keep navigation on the left. Ask about departure, then the route. Focus shifts from the trip to route notes without moving nodes. Check citations independently. Late results cannot replace current focus. Switching to an unrelated project clears the travel graph. |
| Local memory graph | Open Memory from the sidebar and select the trip in the graph. Keep selection in list view. Editing the date updates Home. Forgetting the event preserves route notes. |
| External sources | Manually import an authorized agent excerpt with attribution. Separate its suggestions from user decisions. |
| Obsidian | Write a linked note in a designated test vault folder. An external edit updates search. Concurrent edits surface a conflict and preserve the file. |
| Languages | Run the first demo in English and Simplified Chinese. Switching locales preserves notes, events and citations. |

## Third step · Test one external agent

Evaluate Codex first. Select a project discussion excerpt and request implementation steps. Preview the destination and payload. Cancellation sends nothing. Returned work stays in a draft until accepted.

Record launch, submission, progress and result support separately. A launch-only integration shows “Opened” and offers manual copying and result import. Automated delegation requires a verified submission and returned result.

## Deferred

Generated Web UI, teaching widgets, complex task dashboards, freeform layouts, 3D and generated assets, library-wide knowledge graph visualization, bulk conversation capture, unattended rewrites, concurrent orchestration and device sync. Measure idle CPU, memory, model requests and time to first response before setting performance budgets.
