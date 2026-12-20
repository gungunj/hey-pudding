import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  dismissHintKey,
  loadDismissedHints,
  pickOpenHint,
} from "@desktop/chat/openHint";
import type { Chat } from "@desktop/chat/session";
import type { Trip } from "@agent-runtime/memory/memory";
import type { Memory } from "@agent-runtime/memory/records";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const chats: Chat[] = [
  { id: 0, draft: "", turns: [] },
  {
    id: 1,
    draft: "",
    turns: [{ question: "周末想去海边，住宿还没定", answer: "好的" }],
  },
];

const openTrip: Trip = {
  start: "2099-05-01",
  end: "2099-05-03",
  zone: "Asia/Shanghai",
  routeOpen: true,
  confirmed: true,
  source: { chat: 1, step: 0 },
};

const undecidedMemory: Memory = {
  id: "mem-open-1",
  category: "decision",
  text: "海边住宿还没定",
  source: { chat: 1, step: 0 },
};

it("prefers confirmed trip with open route and formats dates", () => {
  const hint = pickOpenHint(chats, 0, openTrip, [undecidedMemory], new Set());
  expect(hint).toMatchObject({
    key: "trip:1:0",
    kind: "trip",
    dates: "2099-05-01 – 2099-05-03",
    sourceChatId: 1,
    step: 0,
  });
});

it("falls back to undecided memory and persists dismissal", () => {
  const dismissed = dismissHintKey("trip:1:0");
  expect(loadDismissedHints().has("trip:1:0")).toBe(true);
  const hint = pickOpenHint(chats, 0, openTrip, [undecidedMemory], dismissed);
  expect(hint).toMatchObject({
    key: "memory:mem-open-1",
    kind: "memory",
    text: "海边住宿还没定",
    sourceChatId: 1,
  });
  const after = dismissHintKey("memory:mem-open-1");
  expect(pickOpenHint(chats, 0, openTrip, [undecidedMemory], after)).toBeUndefined();
});

it("skips hints belonging to the active chat or deleted chats", () => {
  expect(pickOpenHint(chats, 1, openTrip, [undecidedMemory], new Set())).toBeUndefined();
  expect(
    pickOpenHint([chats[0]], 0, openTrip, [undecidedMemory], new Set()),
  ).toBeUndefined();
});

it("returns undefined when there are no open items", () => {
  const closedTrip: Trip = { ...openTrip, routeOpen: false };
  const resolved: Memory = {
    id: "m2",
    category: "decision",
    text: "Database uses SQLite",
    source: { chat: 1, step: 0 },
  };
  expect(pickOpenHint(chats, 0, closedTrip, [resolved], new Set())).toBeUndefined();
});
