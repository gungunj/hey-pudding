import { beforeEach, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  isTauri: () => true,
  Channel: class {},
}));
const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => store.get(key),
  setItem: (key: string, value: string) => store.set(key, value),
});
const { useModel, saveProfile, loadProfile } =
  await import("../../src/agent/models");
const { submitModel, stop, generate } = await import("../../src/agent/turn");
const { useSession } = await import("../../src/chat/session");
const state = useSession.getState;
beforeEach(() => {
  store.clear();
  invoke.mockReset();
  useSession.setState(useSession.getInitialState(), true);
  useModel.setState(useModel.getInitialState(), true);
  state().edit("hello");
});
it("keeps credentials out of profile storage and switches providers independently", async () => {
  await saveProfile({ ...loadProfile("openai"), model: "test-a" }, "fake-key");
  await saveProfile({ ...loadProfile("deepseek"), model: "test-b" }, "");
  expect(loadProfile("openai").model).toBe("test-a");
  expect(loadProfile("deepseek").model).toBe("test-b");
  expect([...store.values()].join("")).not.toContain("fake-key");
});
it("requires review for remote calls and preserves drafts on cancellation", async () => {
  await saveProfile(loadProfile("openai"), "");
  invoke.mockResolvedValueOnce({ local: false });
  await submitModel();
  expect(useModel.getState().run?.preview).toBeDefined();
  await generate(false);
  stop();
  expect(invoke.mock.calls.map(([name]) => name)).toEqual([
    "configure_model",
    "prepare_turn",
    "cancel_turn",
  ]);
  expect(state().chats[0].draft).toBe("hello");
});
it("routes streams to their original chat and ignores late chunks", async () => {
  let late: (s: string) => void = () => {};
  invoke
    .mockResolvedValueOnce({ local: true })
    .mockImplementationOnce(async (_, args) => {
      late = args.channel.onmessage;
      late("first");
      await vi.waitFor(() =>
        expect(useModel.getState().run?.answer).toBe("first"),
      );
      state().start();
      state().edit("other");
      return "first response";
    });
  await submitModel();
  late("stale");
  expect(state().selected).toBe(1);
  expect(state().chats.find((c) => c.id === 1)?.draft).toBe("other");
  expect(state().chats.find((c) => c.id === 0)?.turns[0].answer).toBe(
    "first response",
  );
  expect(useModel.getState().run).toBeUndefined();
});
it("retains the input on timeout without adding partial history", async () => {
  invoke
    .mockResolvedValueOnce({ local: true })
    .mockRejectedValueOnce("timedOut");
  await submitModel();
  expect(useModel.getState().error?.code).toBe("timedOut");
  expect(state().chats[0]).toMatchObject({ draft: "hello", turns: [] });
});

it("blocks a withdrawn Wiki excerpt even if a remote preview was already open", async () => {
  await saveProfile(loadProfile("openai"), "");
  const ref = {
    kind: "wiki" as const,
    title: "Trail",
    excerpt: "Bay",
    version: null,
  };
  invoke
    .mockResolvedValueOnce([
      {
        source: "a",
        model: "test",
        entries: [{ title: "Trail", summary: "Bay", quote: "private source" }],
      },
    ])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ local: false });
  await submitModel([ref]);
  const request = invoke.mock.calls.find(([cmd]) => cmd === "prepare_turn")![1];
  expect(request.references).toEqual([ref]);
  expect(JSON.stringify(request)).not.toContain("private source");
  invoke.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
  await generate(true);
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain("run_turn");
  expect(useModel.getState().error?.code).toBe("referenceError");
  expect(state().chats[0].draft).toBe("hello");
});

it("keeps trip details and the resulting answer out of subsequent model history", async () => {
  const ref = {
    kind: "trip" as const,
    start: "2099-10-12",
    end: "2099-10-13",
    zone: "UTC",
  };
  useSession.setState({
    trip: {
      ...ref,
      confirmed: true,
      routeOpen: true,
      source: { chat: 0, step: 0 },
    },
  });
  invoke
    .mockResolvedValueOnce({ local: true })
    .mockResolvedValueOnce("2099-10-12");
  await submitModel([ref]);
  expect(state().chats[0].turns[0].references).toEqual([{ kind: "trip" }]);
  state().edit("different topic");
  invoke.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
  invoke.mockResolvedValueOnce({ local: true }).mockResolvedValueOnce("ok");
  await submitModel();
  expect(
    invoke.mock.calls.filter(([name]) => name === "prepare_turn").at(-1)![1],
  ).toMatchObject({
    history: [],
    references: [],
  });
});

it("rejects unconfirmed and expired trips before preparing the request", async () => {
  for (const confirmed of [false, true]) {
    const date = confirmed ? "2001-01-01" : "2099-01-01";
    const ref = { kind: "trip" as const, start: date, end: date, zone: "UTC" };
    useSession.setState({
      trip: {
        ...ref,
        confirmed,
        routeOpen: true,
        source: { chat: 0, step: 0 },
      },
    });
    await submitModel([ref]);
    expect(useModel.getState().error?.code).toBe("referenceError");
  }
  expect(invoke).not.toHaveBeenCalled();
});

it("uses the current edit only while its topic has a live source", async () => {
  const { excerpts } = await import("../../src/agent/references");
  const records = [
    {
      source: "a",
      model: "test",
      entries: [{ title: "Bay", summary: "Old", quote: "Not attached" }],
    },
  ];
  const revisions = [{ page: "bay", version: 2, body: "Updated", created: 1 }];
  expect(excerpts(records, revisions)).toEqual([
    { kind: "wiki", title: "Bay", version: 2, excerpt: "Updated" },
  ]);
  expect(excerpts([], revisions)).toEqual([]);
});

it("retrieves related sources inside Pi and only streams after remote approval", async () => {
  await saveProfile(loadProfile("openai"), "");
  state().edit("按照我的行程给我规划海岸步道攻略");
  useSession.setState({
    trip: {
      confirmed: true,
      start: "2099-01-01",
      end: "2099-01-02",
      zone: "UTC",
      source: { chat: 0, step: 0 },
      routeOpen: true,
    },
  });
  const records = [
    {
      source: "a",
      model: "test",
      entries: [
        { title: "海岸步道", summary: "沿途有灯塔", quote: "raw" },
        { title: "销售计划", summary: "private", quote: "private" },
      ],
    },
  ];
  invoke.mockImplementation(async (name, args) => {
    if (name === "list_wiki") return records;
    if (name === "wiki_revisions") return [];
    if (name === "prepare_turn") return { local: false };
    if (name === "run_turn") {
      expect(args.approved).toBe(true);
      args.channel.onmessage("灯塔");
      return "灯塔";
    }
  });
  await submitModel();
  expect(invoke.mock.calls.map(([name]) => name)).not.toContain("run_turn");
  const refs = invoke.mock.calls.find(([name]) => name === "prepare_turn")![1]
    .references;
  expect(refs.map((r: { kind: string }) => r.kind)).toEqual(["trip", "wiki"]);
  expect(JSON.stringify(refs)).not.toMatch(/private|raw/);
  await Promise.all([generate(true), generate(true)]);
  expect(
    invoke.mock.calls.filter(([name]) => name === "run_turn"),
  ).toHaveLength(1);
  expect(state().chats[0].turns[0].answer).toEqual("灯塔");
});
it("cancels a Pi turn while retrieving without preparing or sending a request", async () => {
  state().edit("Review lighthouse plan");
  let release!: () => void;
  invoke.mockImplementation((name) =>
    name === "list_wiki"
      ? new Promise((resolve) => {
          release = () => resolve([]);
        })
      : Promise.resolve([]),
  );
  const task = submitModel();
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  stop();
  release();
  await task;
  expect(invoke.mock.calls.map(([name]) => name)).not.toContain("prepare_turn");
  expect(state().chats[0].turns).toHaveLength(0);
});

it("disables both Wiki and memory lookup for a single turn", async () => {
  useSession.setState({
    trip: {
      confirmed: true,
      start: "2099-01-01",
      end: "2099-01-02",
      zone: "UTC",
      source: { chat: 0, step: 0 },
      routeOpen: true,
    },
  });
  state().edit("我的行程什么时候开始？");
  invoke
    .mockResolvedValueOnce({ local: true })
    .mockResolvedValueOnce("No context");
  await submitModel([]);
  expect(invoke.mock.calls.map(([name]) => name)).toEqual([
    "prepare_turn",
    "run_turn",
  ]);
  expect(invoke.mock.calls[0][1].references).toEqual([]);
});
it("degrades to a visible ungrounded answer if the Wiki cannot be read", async () => {
  state().edit("查询年假规定");
  invoke
    .mockRejectedValueOnce("wikiError")
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ local: true })
    .mockResolvedValueOnce("No context");
  await submitModel();
  expect(state().chats[0].turns[0]).toMatchObject({
    lookupFailed: true,
    references: [],
  });
});
