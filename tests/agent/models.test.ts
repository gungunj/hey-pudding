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
const {
  useModel,
  saveProfile,
  loadProfile,
  inferProviderKind,
  loadProviderEntries,
  memoryExtractionPermission,
  saveProviderEntries,
} = await import("@agent-runtime/pi/models");
const { submitModel, stop } = await import("@agent-runtime/pi/turn");
const { useSession } = await import("@desktop/chat/session");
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
it.each(["openai", "deepseek", "custom"] as const)(
  "sends %s chat in one action without implicit references or repeat approvals",
  async (provider) => {
    const profile = loadProfile(provider);
    if (provider === "custom")
      Object.assign(profile, {
        base: "https://example.org/v1",
        model: "sample",
      });
    await saveProfile({ ...profile, autoRefs: false }, "");
    state().edit("我们决定 Atlas 使用蓝色");
    state().send();
    state().start();
    state().edit("请为 Atlas 写一份计划");
    invoke.mockResolvedValueOnce({ local: false }).mockResolvedValueOnce("OK");
    await Promise.all([submitModel(), submitModel()]);
    expect(invoke.mock.calls.map(([name]) => name)).toEqual([
      "configure_model",
      "prepare_turn",
      "run_turn",
    ]);
    expect(invoke.mock.calls[1][1]).toMatchObject({
      references: [],
      history: [],
    });
    expect(state().chats[0].turns[0].answer).toBe("OK");
    expect(useModel.getState().run).toBeUndefined();
  },
);
it("never writes the API key to WebView storage", async () => {
  await saveProfile(loadProfile("openai"), "temporary-test-value");
  expect(invoke.mock.calls[0][1].profile).not.toHaveProperty("sessionOnly");
  expect(invoke.mock.calls[0][1].key).toBe("temporary-test-value");
  expect([...store.values()].join("")).not.toContain("temporary-test-value");
});
it("cancels a prepared request if the selected model changes", async () => {
  await saveProfile({ ...loadProfile("openai"), autoRefs: true }, "");
  state().edit("待办：提交 Atlas 报告");
  state().send();
  state().start();
  state().edit("请为 Atlas 起草简报");
  invoke.mockImplementation(async (name) => {
    if (name === "prepare_turn") {
      useModel.setState({profile: loadProfile("deepseek")});
      return {local:false};
    }
    return [];
  });
  await submitModel();
  expect(invoke.mock.calls.map(([name]) => name)).toContain("cancel_turn");
  expect(invoke.mock.calls.map(([name]) => name)).not.toContain("run_turn");
  expect(state().chats[0].draft).toBe("请为 Atlas 起草简报");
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

it("rechecks manually attached Wiki excerpts immediately before sending", async () => {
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
  invoke.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
  await submitModel([{ ...ref, sources: ["a"] }]);
  const request = invoke.mock.calls.find(([cmd]) => cmd === "prepare_turn")![1];
  expect(request.references).toEqual([ref]);
  expect(JSON.stringify(request)).not.toContain("private source");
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
  const { excerpts } = await import("@agent-runtime/context/references");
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

it("retrieves related sources and streams once without an approval step", async () => {
  await saveProfile({ ...loadProfile("openai"), autoRefs: true }, "");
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
      args.channel.onmessage("灯塔");
      return "灯塔";
    }
  });
  await submitModel();
  const refs = invoke.mock.calls.find(([name]) => name === "prepare_turn")![1]
    .references;
  expect(refs.map((r: { kind: string }) => r.kind)).toEqual(["trip", "wiki"]);
  expect(JSON.stringify(refs)).not.toMatch(/private|raw/);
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

it.each(["openai", "deepseek", "custom"] as const)(
  "revalidates %s references before streaming and keeps local IDs out of requests",
  async (provider) => {
    const profile = loadProfile(provider);
    if (provider === "custom")
      Object.assign(profile, { base: "https://example.org/v1", model: "test" });
    await saveProfile({ ...profile, autoRefs: true }, "");
    state().edit("待办：整理 Atlas 资料");
    state().send();
    useSession.setState({
      memories: [
        {
          id: "0-0-0",
          category: "event",
          text: "待办：整理 Atlas 资料",
          source: { chat: 0, step: 0 },
        },
      ],
    });
    state().start();
    state().edit("帮我撰写 Atlas 简报");
    const memory = state().memories[0];
    let attempt = 0;
    invoke.mockImplementation(async (name, args) => {
      if (name === "list_wiki" || name === "wiki_revisions") return [];
      if (name === "prepare_turn") {
        if (++attempt === 1) state().moveEvent(memory.id, "2099-11-06");
        else if (attempt === 2) state().forget(memory.id);
        return { local: false, request: args };
      }
      if (name === "run_turn") {
        args.channel.onmessage("Atlas");
        return "Atlas draft";
      }
    });
    await submitModel();
    const request = invoke.mock.calls.find(([name]) => name === "prepare_turn")![1];
    expect(request).toMatchObject({
      history: [],
      references: [{ kind: "memory", category: "event", excerpt: memory.text }],
    });
    expect(JSON.stringify(request)).not.toContain(memory.id);
    expect(useModel.getState().error?.code).toBe("referenceError");
    expect(invoke.mock.calls.some(([name]) => name === "run_turn")).toBe(false);
    await submitModel();
    expect(JSON.stringify(invoke.mock.calls.filter(([name]) => name === "prepare_turn").at(-1)![1])).toContain(
      "2099-11-06",
    );
    expect(useModel.getState().error?.code).toBe("referenceError");
    await submitModel([]);
    expect(
      invoke.mock.calls.filter(([name]) => name === "prepare_turn").at(-1)![1]
        .references,
    ).toEqual([]);
    expect(
      invoke.mock.calls.filter(([name]) => name === "run_turn"),
    ).toHaveLength(1);
    expect(state().chats[0].turns[0].answer).toBe("Atlas draft");
  },
);

it("recalls locally, scopes manual memory to one model turn and keeps history clean", async () => {
  const { memoryRef } = await import("@agent-runtime/context/references");
  await saveProfile(loadProfile("openai"), "");
  state().edit("我偏好简洁的回复");
  state().send();
  useSession.setState({
    memories: [
      {
        id: "0-0-0",
        category: "preference",
        text: "我偏好简洁的回复",
        source: { chat: 0, step: 0 },
      },
    ],
  });
  const memory = state().memories[0];
  state().start();
  state().edit("我有哪些偏好？");
  await submitModel();
  expect(state().chats[0].turns[0]).toMatchObject({
    local: true,
    memoryIds: [memory.id],
  });
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(["configure_model"]);
  state().edit("Give me a draft");
  invoke
    .mockResolvedValueOnce({ local: false })
    .mockResolvedValueOnce("brief draft");
  await submitModel([memoryRef(memory)]);
  expect(state().chats[0].turns[1].memoryIds).toEqual([memory.id]);
  state().edit("我有哪些偏好？");
  invoke
    .mockResolvedValueOnce({ local: false })
    .mockRejectedValueOnce("connection");
  await submitModel([]);
  expect(invoke.mock.calls.at(-2)![1]).toMatchObject({
    history: [],
    references: [],
  });
  stop();
  expect(state().chats[0].draft).toBe("我有哪些偏好？");
  expect(state().chats[0].turns).toHaveLength(2);
});

it("combines cross-chat decisions and Wiki evidence without transmitting local source IDs", async () => {
  await saveProfile(loadProfile("ollama"), "");
  state().edit("我们决定 Atlas 使用 SQLite");
  state().send();
  useSession.setState({
    memories: [
      {
        id: "0-0-0",
        category: "decision",
        text: "我们决定 Atlas 使用 SQLite",
        source: { chat: 0, step: 0 },
      },
    ],
  });
  state().start();
  state().edit("Atlas 项目为什么决定用 SQLite？");
  invoke.mockImplementation(async (name) => {
    if (name === "list_wiki")
      return [
        {
          source: "local-only",
          model: "test",
          entries: [{ title: "Atlas", summary: "支持离线", quote: "raw" }],
        },
      ];
    if (name === "wiki_revisions") return [];
    if (name === "prepare_turn") return { local: true };
    if (name === "run_turn") return "OK";
  });
  await submitModel();
  const request = invoke.mock.calls.find(
    ([name]) => name === "prepare_turn",
  )![1];
  expect(request.references.map((r: { kind: string }) => r.kind)).toEqual([
    "memory",
    "wiki",
  ]);
  expect(JSON.stringify(request)).not.toMatch(/local-only|raw/);
  const turn = state().chats[0].turns[0];
  expect(turn.references).toEqual([
    { kind: "wiki", title: "Atlas", version: null, sources: ["local-only"] },
  ]);
  expect(turn.memoryIds).toHaveLength(1);
});
it("rejects a replacement with identical text while preparing a cloud request", async () => {
  await saveProfile({ ...loadProfile("openai"), autoRefs: true }, "");
  state().edit("介绍海岸步道");
  let source = "first";
  invoke.mockImplementation(async (name) => {
    if (name === "list_wiki")
      return [
        {
          source,
          model: "test",
          entries: [{ title: "海岸步道", summary: "灯塔", quote: "raw" }],
        },
      ];
    if (name === "wiki_revisions") return [];
    if (name === "prepare_turn") { source = "replacement"; return { local: false }; }
  });
  await submitModel();
  expect(useModel.getState().error?.code).toBe("referenceError");
  expect(invoke.mock.calls.map(([name]) => name)).not.toContain("run_turn");
});

it("saves cloud indexing separately from chat retrieval and other providers", async () => {
  await saveProfile({ ...loadProfile("openai"), autoWiki: true }, "");
  expect(loadProfile("openai").autoWiki).toBe(true);
  expect(loadProfile("openai").autoRefs).toBe(true);
  expect(loadProfile("deepseek").autoWiki).toBe(true);
  await saveProfile({ ...loadProfile("openai"), autoWiki: false }, "");
  expect(loadProfile("openai").autoWiki).toBe(false);
});

it("merges user models in localStorage without injecting predefined presets or leaking into Rust IPC", async () => {
  await saveProfile(
    {
      ...loadProfile("deepseek"),
      model: "deepseek-v4-custom",
      models: ["deepseek-chat", "deepseek-v4-custom", "deepseek-chat"],
    },
    "sk-test-catalog",
  );
  const loaded = loadProfile("deepseek");
  expect(loaded.model).toBe("deepseek-v4-custom");
  expect(loaded.models).toEqual(["deepseek-chat", "deepseek-v4-custom"]);
  expect(loadProfile("openai").models).toEqual(["gpt-4.1-mini"]);
  expect(invoke.mock.calls[0][1].profile).not.toHaveProperty("models");
});

it("infers provider kind from base URL and defaults to a single active entry", () => {
  expect(inferProviderKind("https://api.deepseek.com/")).toBe("deepseek");
  expect(inferProviderKind("https://api.openai.com/v1")).toBe("openai");
  expect(inferProviderKind("http://127.0.0.1:11434/v1")).toBe("ollama");
  expect(inferProviderKind("https://gateway.example.com/v1")).toBe("custom");
  expect(loadProviderEntries()).toHaveLength(1);
  saveProviderEntries([
    {
      id: "custom-1",
      name: "My Gateway",
      provider: "custom",
      base: "https://gateway.example.com/v1",
      model: "my-model",
      models: ["my-model"],
    },
  ]);
  expect(loadProviderEntries().map((e) => e.name)).toEqual(["My Gateway"]);
});

it("keeps the global extraction switch independent of model selection", async () => {
  invoke.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect(await memoryExtractionPermission()).toBe(true);
  expect(await memoryExtractionPermission(false)).toBe(false);
  await saveProfile(loadProfile("openai"), "");
  expect(invoke.mock.calls.slice(0, 2)).toEqual([
    ["memory_extraction_permission", { enabled: null }],
    ["memory_extraction_permission", { enabled: false }],
  ]);
  expect(invoke.mock.calls[2][1]).not.toHaveProperty("memoryExtraction");
});

it.each([true, false])("only queues a native-authorized turn (permission %s)", async (extraction) => {
  await saveProfile(loadProfile("openai"), "");
  invoke.mockImplementation(async name => name === "prepare_turn" ? { local: false, extraction } : name === "run_turn" ? "OK" : []);
  await submitModel();
  const turn = state().chats[0].turns[0];
  expect(turn.extractionId).toBe(extraction ? invoke.mock.calls.find(([name]) => name === "prepare_turn")![1].id : undefined);
});

it("forwards noRecord to prepare_turn, suppresses extractionId, and marks the saved turn", async () => {
  await saveProfile(loadProfile("openai"), "");
  state().edit("我们决定本周不记录这个草稿");
  invoke.mockImplementation(async (name) => {
    if (name === "prepare_turn") return { local: false, extraction: true };
    if (name === "run_turn") return "OK";
    return [];
  });
  await submitModel(undefined, { noRecord: true });
  const prepareArgs = invoke.mock.calls.find(([name]) => name === "prepare_turn")![1];
  expect(prepareArgs.noRecord).toBe(true);
  const turn = state().chats[0].turns[0];
  expect(turn.noRecord).toBe(true);
  expect(turn.extractionId).toBeUndefined();
  expect(state().memories).toHaveLength(0);
});

it("keeps the prepared memory and trip versions when the chat switches mid-stream", async () => {
  await saveProfile(loadProfile("openai"), "");
  const trip = {
    source: { chat: 0, step: 2 },
    version: 4,
    confirmed: true,
    routeOpen: true,
    start: "2099-01-01",
    end: "2099-01-02",
    zone: "UTC",
  };
  useSession.setState({
    memories: [
      { id: "db", category: "decision", text: "Use SQLite", version: 3 },
    ],
    trip,
  });
  invoke
    .mockResolvedValueOnce({ local: false })
    .mockImplementationOnce(async () => {
      state().start("other");
      return "OK";
    });
  vi.stubGlobal("window", {});
  try {
    await submitModel([
      { kind: "memory", id: "db", category: "decision", excerpt: "Use SQLite" },
      { kind: "trip", start: trip.start, end: trip.end, zone: trip.zone },
    ]);
  } finally {
    vi.stubGlobal("window", undefined);
  }
  expect(
    invoke.mock.calls.find(([name]) => name === "prepare_turn")?.[1].bindings
      .references,
  ).toEqual([
    { id: "db", scope_id: "personal", version: 3 },
    { id: "trip:0:2", scope_id: "personal", version: 4 },
  ]);
  expect(
    state().chats.find((c) => c.id === 0)?.turns[0]?.context?.sent,
  ).toEqual([
    {
      kind: "memory",
      id: "db",
      category: "decision",
      scopeId: "personal",
      version: 3,
    },
    { kind: "trip", id: "trip:0:2", scopeId: "personal", version: 4 },
  ]);
});

it("delegates desktop auto-retrieval to prepare_turn and adopts authoritative preview.sent", async () => {
  await saveProfile({ ...loadProfile("openai"), autoRefs: true }, "");
  state().edit("Atlas 项目为什么决定用 SQLite？");
  invoke.mockImplementation(async (name) => {
    if (name === "memory_service") {
      return {
        scopes: [{ id: "personal", label: "Personal" }],
        memories: [],
        preferences: [],
        trips: [],
      };
    }
    if (name === "prepare_turn") {
      return {
        local: false,
        sent: [
          {
            kind: "memory",
            id: "m-1",
            scopeId: "personal",
            category: "decision",
            version: 2,
          },
          {
            kind: "wiki",
            title: "atlas architecture",
            version: 1,
          },
        ],
      };
    }
    if (name === "run_turn") return "SQLite supports offline storage.";
    return [];
  });
  vi.stubGlobal("window", {});
  try {
    await submitModel();
  } finally {
    vi.stubGlobal("window", undefined);
  }
  const called = invoke.mock.calls.map(([name]) => name);
  expect(called).not.toContain("list_wiki");
  expect(called).not.toContain("wiki_revisions");
  const prepareArgs = invoke.mock.calls.find(([name]) => name === "prepare_turn")![1];
  expect(prepareArgs.bindings).toMatchObject({
    scope_id: "personal",
    auto_retrieve: true,
    retrieval_query: "Atlas 项目为什么决定用 SQLite？",
    references: [],
  });
  const turn = state().chats[0].turns[0];
  expect(turn.memoryIds).toEqual(["m-1"]);
  expect(turn.references).toEqual([
    { kind: "wiki", title: "atlas architecture", version: 1, sources: undefined },
  ]);
  expect(turn.context?.sent).toEqual([
    {
      kind: "memory",
      id: "m-1",
      scopeId: "personal",
      category: "decision",
      version: 2,
    },
    {
      kind: "wiki",
      title: "atlas architecture",
      version: 1,
    },
  ]);
});

it("passes auto_retrieve: false on desktop manual override turns", async () => {
  await saveProfile({ ...loadProfile("openai"), autoRefs: true }, "");
  state().edit("Atlas 项目为什么决定用 SQLite？");
  invoke.mockImplementation(async (name) => {
    if (name === "memory_service") {
      return {
        scopes: [{ id: "personal", label: "Personal" }],
        memories: [],
        preferences: [],
        trips: [],
      };
    }
    if (name === "prepare_turn") return { local: false, sent: [] };
    if (name === "run_turn") return "No context.";
    return [];
  });
  vi.stubGlobal("window", {});
  try {
    await submitModel([]);
  } finally {
    vi.stubGlobal("window", undefined);
  }
  const prepareArgs = invoke.mock.calls.find(([name]) => name === "prepare_turn")![1];
  expect(prepareArgs.bindings).toMatchObject({
    auto_retrieve: false,
    references: [],
  });
  expect(prepareArgs.bindings).not.toHaveProperty("retrieval_query");
});
