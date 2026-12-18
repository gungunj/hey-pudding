import { describe, expect, it } from "vitest";
import { distillChat } from "@desktop/notes/distill";
import type { Chat } from "@desktop/chat/session";
import type { Memory } from "@agent-runtime/memory/records";

const labels = {
  fallbackTitle: "Quick chat",
  decisions: "Project decision",
  events: "Task or event",
  preferences: "Personal preference",
  trip: "Trip",
  openRoute: "Route undecided",
  discussion: "Discussion notes",
  replyLabel: "Pudding’s reply · for reference only",
  turnLabel: (n: number) => `Turn ${n}`,
};

describe("distillChat", () => {
  it("distills multi-turn chats with structured memories, trip and turn citations", () => {
    const chat: Chat = {
      id: 7,
      draft: "",
      turns: [
        {
          question: "We decided Atlas will use SQLite for local storage.",
          answer: "Noted. SQLite keeps data local and atomic.",
          created: 100,
        },
        {
          question: "TBD: Atlas export format for Obsidian.",
          answer: "We can compare YAML frontmatter vs plain Markdown.",
          created: 200,
        },
      ],
    };
    const memories: Memory[] = [
      {
        id: "m1",
        category: "decision",
        text: "Atlas uses SQLite",
        source: { chat: 7, step: 0 },
      },
      {
        id: "m2",
        category: "event",
        text: "Atlas export format TBD",
        due: "2026-12-20",
        source: { chat: 7, step: 1 },
      },
      {
        id: "m-other",
        category: "preference",
        text: "Unrelated chat memory",
        source: { chat: 99, step: 0 },
      },
    ];

    const note = distillChat(
      chat,
      memories,
      {
        start: "2026-12-19",
        end: "2026-12-20",
        zone: "Asia/Shanghai",
        confirmed: true,
        routeOpen: true,
        source: { chat: 7, step: 0 },
      },
      labels,
    );

    expect(note.base).toBeNull();
    expect(note.sources).toEqual([
      { chat: 7, step: 0, created: 100 },
      { chat: 7, step: 1, created: 200 },
    ]);
    expect(note.text).toContain("# We decided Atlas will use SQLite for local storage.");
    expect(note.text).toContain("## Project decision");
    expect(note.text).toContain("Atlas uses SQLite");
    expect(note.text).toContain("Turn 1");
    expect(note.text).toContain("## Task or event");
    expect(note.text).toContain("2026-12-20");
    expect(note.text).not.toContain("Unrelated chat memory");
    expect(note.text).toContain("## Trip");
    expect(note.text).toContain("Route undecided");
    expect(note.text).toContain("## Discussion notes");
    expect(note.text).toContain("> Pudding’s reply · for reference only");
  });
});
