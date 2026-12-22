import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { day, tripId, validDates, type Trip } from "@agent-runtime/memory/memory";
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

function seedConfirmedTrip(overrides: Partial<Trip> = {}) {
  state().complete(
    0,
    { question: "周末想去海边，路线还没定", answer: "好的" },
    {
      trip: {
        source,
        start: "2026-12-19",
        end: "2026-12-20",
        zone: "UTC",
        routeOpen: true,
        confirmed: true,
        ...overrides,
      },
    },
  );
}

it("does not intercept travel phrases with pre-reply local regex rules", () => {
  for (const text of [
    "周末想去海边，路线还没定",
    "I’m going to the coast this weekend.",
    "把旅行推迟一周",
    "这次坐高铁",
    "忘记行程",
  ]) {
    state().edit(text);
    expect(state().respondLocally()).toBe(false);
  }
  expect(state().trip).toBeUndefined();
});

it("expires after local midnight and never recreates from history", () => {
  seedConfirmedTrip({ zone: "Asia/Shanghai" });
  vi.setSystemTime(new Date("2026-12-20T15:59:59Z"));
  restart();
  expect(state().trip?.confirmed).toBe(true);
  vi.setSystemTime(new Date("2026-12-20T16:00:00Z"));
  restart();
  expect(state().trip).toBeUndefined();
  restart();
  expect(state().chats[0].turns).toHaveLength(1);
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
  expect(tripId(source)).toBe("trip:0:0");
});

it("clears memory on source deletion and never reuses source ids", () => {
  seedConfirmedTrip();
  const previous = state();
  state().edit("new draft");
  expect(patchFor(1, previous, state()).changes[0]).toMatchObject({
    offset: 1,
    turns: [],
    draft: "new draft",
  });
  state().remove(0);
  expect(patchFor(1, previous, state()).removed).toEqual([0]);
  restart();
  expect(state().trip).toBeUndefined();
  expect(state().selected).toBe(1);
});

it("reschedules and forgets across restarts without changing the source or another draft", () => {
  seedConfirmedTrip();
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
  seedConfirmedTrip();
  const confirmed = state();
  expect(patchFor(0, initial, confirmed).memory).toMatchObject([
    { action: "trip", confirmed: true, source, routeOpen: true },
  ]);
  state().forgetTrip();
  expect(patchFor(1, confirmed, state()).memory).toEqual([
    { action: "clearTrip", id: "trip:0:0", expectedVersion: 1 },
  ]);
});
