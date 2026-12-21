import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clue, day, intent, validDates } from "@agent-runtime/memory/memory";
vi.stubGlobal("localStorage", { getItem: () => null });
const { useSession } = await import("@desktop/chat/session");
const { patchFor, restore } = await import("@desktop/chat/workspace");
const state = useSession.getState;
const source = { chat: 0, step: 0 };
const start = new Date("2026-12-15T10:00:00Z");
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  useSession.setState(useSession.getInitialState(), true);
});
afterEach(() => vi.useRealTimers());
function restart() {
  const { state: meta } = patchFor(0, useSession.getInitialState(), state());
  const saved = JSON.parse(
    JSON.stringify({
      state: { ...meta, trip: state().trip, memories: state().memories },
      chats: state().chats,
      revision: 1,
    }),
  );
  useSession.setState(useSession.getInitialState(), true);
  useSession.setState(restore(saved));
  state().expire();
}
function trip() {
  state().edit("周末想去海边，路线还没定");
  expect(state().respondLocally()).toBe(true);
  expect(state().trip).toMatchObject({
    source,
    confirmed: false,
    routeOpen: true,
    start: "2026-12-19",
    end: "2026-12-20",
  });
  state().edit("对，周六去，周日回来");
  expect(state().respondLocally()).toBe(true);
  expect(state().trip?.confirmed).toBe(true);
}
it("recalls an unresolved route with the original source across days and languages", () => {
  trip();
  state().edit("草稿");
  vi.setSystemTime(new Date("2026-12-16T09:00:00Z"));
  restart();
  expect(state().chats[0].draft).toBe("草稿");
  state().start();
  state().edit("What did we leave open yesterday?");
  expect(state().respondLocally()).toBe(true);
  expect(state().chats[0].turns[0]).toMatchObject({
    local: true,
    source,
    answer: expect.stringContaining("route open"),
  });
  state().edit("我是帮朋友查的");
  expect(state().respondLocally()).toBe(true);
  restart();
  expect(state().trip).toBeUndefined();
  expect(state().chats[1].turns[0].question).toContain("海边");
});
it("expires after local midnight and never recreates from history", () => {
  trip();
  useSession.setState({ trip: { ...state().trip!, zone: "Asia/Shanghai" } });
  vi.setSystemTime(new Date("2026-12-20T15:59:59Z"));
  restart();
  expect(state().trip?.confirmed).toBe(true);
  vi.setSystemTime(new Date("2026-12-20T16:00:00Z"));
  restart();
  expect(state().trip).toBeUndefined();
  restart();
  expect(state().chats[0].turns).toHaveLength(2);
  expect(state().trip).toBeUndefined();
});
it("uses the event timezone even across DST", () => {
  expect(day("America/New_York", new Date("2026-03-09T03:59:00Z"))).toBe(
    "2026-03-08",
  );
  expect(day("America/New_York", new Date("2026-03-09T04:00:00Z"))).toBe(
    "2026-03-09",
  );
  expect(validDates("2026-12-20", "2026-12-19", "UTC")).toBe(false);
});
it("does not promote suggestions or dismissed clues", () => {
  state().complete(0, { question: "项目配色", answer: "周末去海边吧" });
  expect(state().trip).toBeUndefined();
  const candidate = clue(
    "I'm thinking of going to the coast this weekend. The route is undecided",
    source,
  )!;
  expect(candidate.routeOpen).toBe(true);
  expect(
    intent("What did we leave open yesterday?", candidate),
  ).toBeUndefined();
  expect(intent("I was looking it up for a friend", candidate)).toBe(
    "withdraw",
  );
  state().edit("周末想去海边");
  state().respondLocally();
  state().edit("不用了");
  expect(state().respondLocally()).toBe(true);
  restart();
  expect(state().trip).toBeUndefined();
});
it("clears memory on source deletion and never reuses source ids", () => {
  trip();
  const previous = state();
  state().edit("new draft");
  expect(patchFor(1, previous, state()).changes[0]).toMatchObject({
    offset: 2,
    turns: [],
    draft: "new draft",
  });
  state().remove(0);
  expect(patchFor(1, previous, state()).removed).toEqual([0]);
  restart();
  expect(state().trip).toBeUndefined();
  expect(state().selected).toBe(1);
});

it("accepts a date correction only after the new dates are confirmed", () => {
  state().edit("这个周末想去海边");
  expect(state().respondLocally()).toBe(true);
  state().edit("改到12月21日到22日");
  expect(state().respondLocally()).toBe(true);
  expect(state().trip).toMatchObject({
    confirmed: false,
    start: "2026-12-21",
    end: "2026-12-22",
    source,
  });
  state().edit("好");
  expect(state().respondLocally()).toBe(true);
  expect(state().trip?.confirmed).toBe(true);
  state().edit("行程改到2027-02-29 到 2027-03-01");
  state().respondLocally();
  expect(state().trip?.start).toBe("2026-12-21");
  state().edit("行程改到2027-03-02 到 2027-03-04");
  state().respondLocally();
  expect(state().trip?.end).toBe("2027-03-04");
  state().edit("忘记行程");
  expect(state().respondLocally()).toBe(true);
  expect(state().trip).toBeUndefined();
});
it("does not interrupt questions or accept consent from another chat or topic", () => {
  for (const text of [
    "推荐一下周末去海边的路线",
    "How should I plan a weekend trip?",
    "周末想去海边，帮我列个清单",
  ]) {
    state().edit(text);
    expect(state().respondLocally()).toBe(false);
  }
  state().edit("I’m going to the coast this weekend.");
  expect(state().respondLocally()).toBe(true);
  state().start();
  state().edit("yes");
  expect(state().respondLocally()).toBe(false);
  state().select(0);
  state().edit("项目配色");
  state().send();
  state().edit("好");
  expect(state().respondLocally()).toBe(false);
  expect(state().trip).toBeUndefined();
});
it("reschedules and forgets across restarts without changing the source or another draft", () => {
  trip();
  state().start();
  state().edit("another topic");
  const chats = state().chats;
  expect(state().reschedule("2026-12-22", "2026-12-21")).toBe(false);
  expect(state().reschedule("2026-12-25", "2026-12-26")).toBe(true);
  restart();
  expect(state().trip).toMatchObject({
    start: "2026-12-25",
    end: "2026-12-26",
    routeOpen: true,
    source,
  });
  state().forgetTrip();
  restart();
  expect(state().trip).toBeUndefined();
  expect(state().chats).toEqual(chats);
  expect(state().reschedule("2026-12-27", "2026-12-28")).toBe(false);
});

it("sends trip confirmation and withdrawal as explicit changes", () => {
  const initial = state();
  trip();
  const confirmed = state();
  expect(patchFor(0, initial, confirmed).memory).toMatchObject([
    { action: "trip", confirmed: true, source, routeOpen: true, askedAt: 0 },
  ]);
  state().forgetTrip();
  expect(patchFor(1, confirmed, state()).memory).toEqual([
    { action: "clearTrip", id: "trip:0:0", expectedVersion: 1 },
  ]);
});

it("M03: postpones a confirmed trip relatively in ZH and EN and recalls only new dates", () => {
  trip();
  state().edit("把旅行推迟一周");
  expect(state().respondLocally()).toBe(true);
  restart();
  expect(state().trip).toMatchObject({
    start: "2026-12-26",
    end: "2026-12-27",
    routeOpen: true,
    source,
  });
  state().edit("Postpone the trip a week");
  expect(state().respondLocally()).toBe(true);
  restart();
  expect(state().trip).toMatchObject({
    start: "2027-01-02",
    end: "2027-01-03",
  });
  state().start();
  state().edit("What are the trip dates?");
  expect(state().respondLocally()).toBe(true);
  const answer = state().chats[0].turns[0].answer;
  expect(answer).toContain("Jan 2");
  expect(answer).not.toContain("Dec 19");
  expect(answer).not.toContain("Dec 26");
});

it("M04: keeps standing driving preference intact when a one-off trip exception is stated", () => {
  state().edit("我通常自驾");
  state().send();
  expect(state().memories).toHaveLength(1);
  expect(state().memories[0].category).toBe("preference");

  state().edit("周末想去海边，路线还没定");
  expect(state().respondLocally()).toBe(true);
  state().edit("对");
  expect(state().respondLocally()).toBe(true);

  state().edit("这次坐高铁");
  expect(state().respondLocally()).toBe(true);
  expect(state().trip?.note).toBe("这次坐高铁");
  expect(state().memories).toHaveLength(1);
  expect(state().memories[0].text).toBe("我通常自驾");

  restart();
  state().start();
  state().edit("What are the trip dates?");
  expect(state().respondLocally()).toBe(true);
  expect(state().chats[0].turns[0].answer).toContain("这次坐高铁");

  state().forgetTrip();
  expect(state().memories).toHaveLength(1);
  expect(state().memories[0].text).toBe("我通常自驾");
});
