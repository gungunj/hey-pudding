import { beforeEach, expect, it, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null });
vi.stubGlobal("navigator", { language: "en" });
const { useSession, fixture } = await import("../../src/chat/session");
const { en, zh } = await import("../../src/shared/i18n");
const state = useSession.getState;
beforeEach(() => {
  useSession.setState(useSession.getInitialState());
});

it("keeps English and Chinese resources aligned", () => {
  expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
});
it("uses the input language and keeps project chat separate from travel", () => {
  expect(fixture("我们聊聊项目配色")).toBe(zh.color);
  expect(fixture("Let’s discuss the palette")).toBe(en.color);
  expect(fixture("周末想去海边")).toBe(zh.travel);
  expect(fixture("A weekend at the coast")).toBe(en.travel);
});
it("preserves drafts and restores conversations without sending", () => {
  state().edit("first");
  state().send();
  state().edit("draft");
  state().start();
  state().edit("second");
  state().send();
  state().select(0);
  expect(state().chats.find((c) => c.id === 0)).toMatchObject({
    draft: "draft",
    turns: [{ question: "first" }],
  });
  expect(state().chats[0].turns).toHaveLength(1);
});
it("ignores blank messages and reuses a blank chat", () => {
  state().start();
  state().edit("  ");
  state().send();
  expect(state().chats).toHaveLength(1);
  expect(state().chats[0].turns).toHaveLength(0);
});

it("keeps deletion in the active project even when another project was used more recently", () => {
  state().edit("personal draft");
  state().start("atlas");
  const first = state().selected;
  state().edit("project draft");
  state().start("other");
  state().edit("other draft");
  state().select(first);
  state().remove(first);
  const replacement = state().chats.find((c) => c.id === state().selected);
  expect(replacement).toMatchObject({ scope: "atlas", draft: "", turns: [] });
  expect(state().nextId).toBeGreaterThan(replacement!.id);
  expect(state().chats.map((c) => c.draft)).toEqual([
    "",
    "other draft",
    "personal draft",
  ]);
});
