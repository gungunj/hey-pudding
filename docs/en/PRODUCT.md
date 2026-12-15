# Product direction and decisions

[简体中文](../zh-CN/PRODUCT.md) · [Overview](../../README.md)

2026-12-15 · Initial product discussion

People work on one project across several AI conversations. Two weeks later, recovering a decision often means rereading a whole thread. Pudding should feel welcome on the desktop. A small gesture can recall what mattered recently. One click should bring back the decision and its evidence.

## Agreed direction

| Decision | Effect on the experience |
| --- | --- |
| Companionship comes first, with both Home and Workspace | Click the character to chat. Open Workspace for longer edits. |
| Appearance follows recent life events | Start with preset study and travel themes. Explore generated clothing, props and scenes later while preserving the character’s identity. |
| Awareness requires consent | Users choose what Pudding can observe. Conversation still works with observation off. |
| Conversations can become lasting knowledge | Turn discussions into editable documents. An LLM-maintained Wiki keeps topics, links and sources together. |
| Support a standalone library and Obsidian | Start from scratch or choose an existing vault. |
| Run an independent agent loop on the client | Remove the OpenClaw dependency. Aim to delegate selected tasks to coding agents or tools such as WorkBuddy. |
| Design for multiple languages | Handle interface text, character voice, model output and source languages independently. |

## Conversation and companionship

Use natural language by default, with Markdown, images and files where helpful. Home suggests what to resume. The right chat panel highlights topical connections separately from citations. Defer generated Web UI, teaching widgets and complex task dashboards.

## One event, three records

“I’m thinking of going to the coast this weekend. We haven’t picked a route yet.” The original message stays in chat. A confirmed date can become a time-limited memory. Create an editable route note when the user asks for one.

The next discussion should update the same note and keep its references. An early train stays a suggestion until the user adopts it. The end of the trip retires the theme and reminders. The user decides whether to keep the note.

## Open questions

- Can people explain why Pudding opened a map and correct a mistaken assumption?
- In another session tomorrow, can they recover a decision, its source and the unresolved questions?
- Which Wiki edits would they delegate? Start by previewing proposed changes.
- Which external tool accepts a bounded task and returns a verifiable result? Test one real integration before committing.

Release scope, character art and the stack remain proposals. The [MVP plan](MVP.md) sets out the proposed order of experiments.
