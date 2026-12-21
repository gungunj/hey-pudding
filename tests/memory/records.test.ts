import { beforeEach, expect, it, vi } from "vitest";
import { extract, matchMemories } from "@agent-runtime/memory/records";
vi.stubGlobal("localStorage", { getItem: () => null });
const { useSession } = await import("@desktop/chat/session");
const { restore, patchFor } = await import("@desktop/chat/workspace");
const state = useSession.getState;
const source = { chat: 0, step: 0 };
beforeEach(() => useSession.setState(useSession.getInitialState(), true));
it("extracts distinct user statements with calendar dates in the user's zone", () => {
  const memories = extract(
    "我们决定用 SQLite。明天要提交报告。我偏好短回复",
    source,
    new Date("2026-12-31T22:00:00Z"),
    "Asia/Shanghai",
  );
  expect(memories.map((m) => m.category)).toEqual([
    "decision",
    "event",
    "preference",
  ]);
  expect(memories[1]).toMatchObject({ due: "2027-01-02", text: "要提交报告" });
  expect(
    extract("I prefer tea. Task: file report tomorrow. We chose Rust.", source),
  ).toHaveLength(3);
  for (const q of [
    "我喜欢什么？",
    "我还没决定选哪个",
    "不要记住我喜欢咖啡",
    "示例：我喜欢糖",
    "I prefer using api keys",
    "Task: 2027-02-30 review",
    "我喜欢猫吗",
    "如果我们决定明天提交",
    "我们决定用什么",
    "I might prefer tea",
  ])
    expect(extract(q, source), q).toEqual([]);
});
it("recalls scoped evidence after restart, reschedules independently and forgets without re-extraction", () => {
  for (const q of [
    "我们决定 Atlas 采用 SQLite",
    "待办：整理资料",
    "我喜欢短回复",
    "We chose Rust for Nova",
    "我喜欢短回复",
  ]) {
    state().edit(q);
    state().send();
  }
  expect(state().memories).toHaveLength(4);
  const event = state().memories.find((m) => m.category === "event")!;
  expect(state().moveEvent(event.id, "2099-02-30")).toBe(false);
  expect(state().moveEvent(event.id, "2099-03-01")).toBe(true);
  const restart = () => {
    const patch = patchFor(0, useSession.getInitialState(), state());
    const saved = JSON.parse(
      JSON.stringify({
        state: { ...patch.state, memories: state().memories },
        chats: state().chats,
        revision: 1,
      }),
    );
    useSession.setState(useSession.getInitialState(), true);
    useSession.setState(restore(saved));
  };
  restart();
  state().start();
  state().edit("Atlas 项目决定用什么？");
  expect(state().respondLocally()).toBe(true);
  const turn = state().chats[0].turns[0];
  expect(turn.answer).toContain("SQLite");
  expect(turn.answer).not.toContain("Nova");
  const decision = state().memories.find((m) => m.id === turn.memoryIds![0])!;
  expect(decision.source).toEqual(source);
  expect(
    matchMemories("What did we decide for Mars?", state().memories, true),
  ).toEqual([]);
  state().edit("我有哪些待办？");
  expect(state().respondLocally()).toBe(true);
  expect(state().chats[0].turns[1].answer).toContain("2099-03-01");
  state().forget(decision.id);
  restart();
  expect(state().memories).toHaveLength(3);
  expect(state().chats[1].turns[0].question).toContain("SQLite");
  state().remove(0);
  expect(state().memories).toEqual([]);
});
it("reads old snapshots without mining past conversations", () => {
  const chats = [
    {
      id: 0,
      draft: "",
      turns: [{ question: "我喜欢黑色", answer: "我喜欢蓝色" }],
    },
  ];
  const state = { order: [0], selected: 0, nextId: 1 };
  expect(restore({ revision: 1, state, chats }).memories).toEqual([]);
  expect(() =>
    restore({
      revision: 1,
      state: {
        ...state,
        memories: extract("我喜欢蓝色", { chat: 0, step: 1 }),
      },
      chats,
    }),
  ).toThrow();
});
it("filters by event day and keeps unrelated projects and suggestions out", () => {
  const rows = extract(
    "今天要寄件。明天要开会。我们决定布丁项目采用 Rust。我喜欢蓝色",
    source,
  );
  expect(
    matchMemories("我明天有什么安排？", rows, true).map((m) => m.text),
  ).toEqual(["要开会"]);
  expect(matchMemories("海星项目决定了什么？", rows, true)).toEqual([]);
  expect(matchMemories("布丁项目决定了什么？", rows, true)).toHaveLength(1);
  expect(matchMemories("我喜欢看什么书", rows)).toEqual([]);
  state().complete(0, { question: "你好", answer: "我们决定了方案" });
  expect(state().memories).toEqual([]);
});

it("recalls labelled open issues separately from decisions and routine tasks", () => {
  const rows = extract(
    "待确认：Atlas 迁移日期。待办：Atlas 打包。未决问题：Nova 部署。Open issue: Atlas backups",
    source,
  );
  for (const query of [
    "Atlas 项目还有哪些未决问题？",
    "What open issues remain for Atlas?",
  ]) {
    expect(matchMemories(query, rows, true).map((m) => m.text)).toEqual([
      "待确认：Atlas 迁移日期",
      "Open issue: Atlas backups",
    ]);
  }
});
it("limits a generic follow-up to the last explicitly named project", () => {
  for (const q of [
    "未决问题：Atlas 颜色",
    "待确认：Nova 图标",
    "我们决定 Atlas 使用蓝色",
  ]) {
    state().edit(q);
    state().send();
  }
  state().start();
  state().edit("Atlas 项目决定了什么？");
  expect(state().respondLocally()).toBe(true);
  state().edit("那还有哪些未决问题？");
  expect(state().respondLocally()).toBe(true);
  const turn = state().chats[0].turns[1];
  expect(turn.answer).toContain("Atlas");
  expect(turn.answer).not.toContain("Nova");
  expect(turn.question).toBe("那还有哪些未决问题？");
});

it("sends only memory changes since the last successful save", () => {
  const initial = state();
  initial.edit("我们决定采用 SQLite。待办：交付");
  state().send();
  const captured = state();
  const first = patchFor(0, initial, captured);
  expect(first.state).not.toHaveProperty("memories");
  expect(first.state).not.toHaveProperty("trip");
  expect(first.memory).toMatchObject([
    { action: "store", id: "0-0-0", category: "decision" },
    { action: "store", id: "0-0-1", category: "event" },
  ]);
  state().edit("草稿");
  expect(patchFor(1, captured, state()).memory).toEqual([]);
  state().moveEvent("0-0-1", "2099-03-01");
  state().forget("0-0-0");
  expect(patchFor(1, captured, state()).memory).toEqual([
    {
      action: "move",
      expectedVersion: 1,
      id: "0-0-1",
      due: "2099-03-01",
      zone: expect.any(String),
    },
    { action: "forget", expectedVersion: 1, id: "0-0-0" },
  ]);
  // Coalescing while another save is in flight must not replay a forgotten item.
  expect(patchFor(0, initial, state()).memory).toMatchObject([
    { action: "store", id: "0-0-1", due: "2099-03-01" },
  ]);
});

it("switches to an isolated project without forgetting or copying another space", () => {
  state().edit("我们决定使用 SQLite");
  state().send();
  state().edit("未发送的内容");
  const previous = state();
  state().start("atlas");
  const switched = state();
  expect(switched.memories).toEqual([]);
  expect(switched.trip).toBeUndefined();
  expect(patchFor(2, previous, switched).memory).toEqual([]);
  expect(patchFor(2, previous, switched).changes[0].scope).toBe("atlas");
  state().edit("What did we decide?");
  expect(state().respondLocally()).toBe(false);
  state().start("personal");
  expect(state().chats.find((c) => c.id === previous.selected)?.draft).toBe(
    "未发送的内容",
  );
});

it("M04: extracts standing transport preferences and skips one-off exceptions", () => {
  expect(extract("我通常自驾", source).map((m) => m.category)).toEqual([
    "preference",
  ]);
  expect(extract("I usually drive", source).map((m) => m.category)).toEqual([
    "preference",
  ]);
  for (const oneOff of [
    "这次坐高铁",
    "这趟我偏好坐高铁",
    "I prefer taking the train this time",
    "For this trip I usually take the train",
  ]) {
    expect(extract(oneOff, source), oneOff).toEqual([]);
  }
});
