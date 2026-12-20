import { expect, it, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
vi.stubGlobal("navigator", { language: "en" });

const { isExplicitlyCited, resolvePreviewTurnContext, sentCounts } =
  await import("@desktop/chat/turnContext");

it("detects explicit citations conservatively and rejects unreferenced sources", () => {
  expect(
    isExplicitlyCited("参考 [[东海岸攻略]] 的建议", {
      kind: "wiki",
      title: "东海岸攻略",
    }),
  ).toBe(true);
  expect(
    isExplicitlyCited("这条回复没有提到任何资料", {
      kind: "wiki",
      title: "东海岸攻略",
    }),
  ).toBe(false);
  expect(
    isExplicitlyCited("行程安排在 2099-05-01 出发", {
      kind: "trip",
      dates: "2099-05-01 – 2099-05-03",
    }),
  ).toBe(false);
  expect(
    isExplicitlyCited("建议使用 React", { kind: "wiki", title: "React" }),
  ).toBe(false);
  const memory = { kind: "memory" as const, title: "DB", body: "Use SQLite" };
  expect(isExplicitlyCited("DB: Use SQLite", memory)).toBe(false);
  expect(isExplicitlyCited("See [[DB]]", memory)).toBe(true);
  expect(
    isExplicitlyCited("普通闲聊", {
      kind: "memory",
      body: "数据库采用 SQLite",
    }),
  ).toBe(false);
});

it("counts only actually sent items and excludes local turns and stripped refs", () => {
  expect(
    sentCounts({
      question: "q",
      answer: "a",
      local: true,
      memoryIds: ["m1"],
      references: [{ kind: "wiki", title: "W", version: 1 }],
    }),
  ).toEqual({ memories: 0, wiki: 0, trip: 0, total: 0 });

  expect(
    sentCounts({
      question: "q",
      answer: "a",
      model: "sample",
      context: { sent: [] },
    }),
  ).toEqual({ memories: 0, wiki: 0, trip: 0, total: 0 });

  expect(
    sentCounts({
      question: "q",
      answer: "a",
      model: "sample",
      context: {
        sent: [
          {
            kind: "memory",
            id: "m1",
            scopeId: "personal",
            category: "decision",
            version: 1,
          },
          { kind: "trip", id: "trip:0:0", scopeId: "personal", version: 1 },
          { kind: "wiki", title: "Atlas", version: 2 },
        ],
      },
    }),
  ).toEqual({ memories: 1, wiki: 1, trip: 1, total: 3 });
});

it("separates sent, local, forgotten and drifted version items in preview context", () => {
  const ctx = resolvePreviewTurnContext(
    {
      question: "q",
      answer: "a",
      model: "sample",
      context: {
        sent: [
          {
            kind: "memory",
            id: "drifted",
            scopeId: "personal",
            category: "decision",
            version: 1,
          },
          {
            kind: "memory",
            id: "gone",
            scopeId: "personal",
            category: "decision",
            version: 1,
          },
        ],
        localRelated: [
          {
            id: "local-1",
            scopeId: "personal",
            category: "preference",
            version: 1,
          },
        ],
      },
    },
    0,
    0,
    [
      {
        id: "drifted",
        category: "decision",
        text: "New secret body",
        version: 2,
      },
      {
        id: "local-1",
        category: "preference",
        text: "Prefer dark mode",
        version: 1,
        source: { chat: 0, step: 0 },
      },
    ],
    undefined,
    "personal",
  );
  expect(ctx.sent_memories[0]).toMatchObject({
    id: "drifted",
    status: "unavailable",
    version: 1,
  });
  expect(ctx.sent_memories[0].body).toBeUndefined();
  expect(ctx.sent_memories[1]).toMatchObject({
    id: "gone",
    status: "forgotten",
  });
  expect(ctx.local_memories[0]).toMatchObject({
    id: "local-1",
    status: "current",
    body: "Prefer dark mode",
  });
  expect(ctx.changes[0]).toMatchObject({
    id: "local-1",
    change_kind: "created",
  });
});

it("attributes trip changes only to recorded writes, never the next reply by position", () => {
  const trip = {
    source: { chat: 0, step: 0 },
    askedAt: 0,
    confirmed: true,
    routeOpen: true,
    start: "2099-01-01",
    end: "2099-01-02",
    zone: "UTC",
  };
  const reply = { question: "Other topic", answer: "ok", local: true };
  for (const noRecord of [false, true]) {
    expect(
      resolvePreviewTurnContext(
        { ...reply, noRecord },
        0,
        1,
        [],
        trip,
        "personal",
      ).changes,
    ).toEqual([]);
  }
  const update = { ...reply, context: { tripChangeId: "trip:0:0" } };
  expect(
    resolvePreviewTurnContext(update, 0, 3, [], trip, "personal").changes[0]
      .change_kind,
  ).toBe("updated");
  expect(
    resolvePreviewTurnContext(
      { ...update, noRecord: true },
      0,
      3,
      [],
      trip,
      "personal",
    ).changes,
  ).toEqual([]);
});
