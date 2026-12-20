import { expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));
vi.stubGlobal("localStorage", { getItem: () => null });
const { initialize, useDisk } = await import("@desktop/chat/workspace");
const { useSession } = await import("@desktop/chat/session");
it("serializes saves, retries a failed append and never persists an incomplete reply", async () => {
  invoke.mockResolvedValueOnce({ revision: 0, state: {}, chats: [] });
  await initialize();
  let release = () => {};
  invoke
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    )
    .mockRejectedValueOnce("storageError");
  const session = useSession.getState();
  session.edit("one");
  session.edit("two");
  session.send();
  expect(invoke).toHaveBeenCalledTimes(2);
  release();
  await vi.waitFor(() => expect(useDisk.getState().error).toBe("storageError"));
  session.edit("third");
  await useDisk.getState().retry?.();
  const last = invoke.mock.calls.at(-1)![1].patch;
  expect(last.revision).toBe(1);
  expect(last.changes[0]).toMatchObject({
    id: 0,
    draft: "third",
    offset: 0,
    turns: [{ question: "two" }],
  });
  expect(useDisk.getState().error).toBeUndefined();
});

it("keeps scope changes separate while a draft save is pending, including a retry", async () => {
  vi.resetModules();
  const { initialize, useDisk } = await import("@desktop/chat/workspace");
  const { useSession } = await import("@desktop/chat/session");
  const chat = { id: 0, scope: "personal", draft: "private", turns: [] };
  const memory = { id: "m", version: 1, category: "decision", text: "SQLite" };
  invoke.mockReset().mockResolvedValueOnce({
    revision: 5,
    state: { selected: 0, order: [0], nextId: 1, memories: [memory] },
    chats: [chat],
  });
  await initialize();
  const session = useSession.getState();
  invoke.mockResolvedValueOnce(undefined).mockRejectedValueOnce("storageError");
  session.edit("draft");
  session.start("atlas");
  session.select(0);
  await vi.waitFor(() => expect(useDisk.getState().error).toBe("storageError"));
  await useDisk.getState().retry?.();
  const patches = invoke.mock.calls.slice(1).map(([, args]) => args.patch);
  expect(patches.flatMap((p) => p.memory)).toEqual([]);
  expect(patches.map((p) => p.state.selected)).toEqual([0, 1, 1, 0]);
  expect(patches.map((p) => p.revision)).toEqual([5, 6, 6, 7]);
});

it("reloads the active project immediately if typing interrupts a projection", async () => {
  vi.resetModules();
  const { initialize, useProjection } =
    await import("@desktop/chat/workspace");
  const { useSession } = await import("@desktop/chat/session");
  vi.stubGlobal("window", { addEventListener: vi.fn(), setInterval: vi.fn() });
  vi.stubGlobal("document", { addEventListener: vi.fn() });
  let release!: (value: unknown) => void;
  const project = { scope: { id: "atlas" }, snapshot_seq: 2, memories: [] };
  try {
    invoke
      .mockReset()
      .mockResolvedValueOnce({ revision: 0, state: {}, chats: [] })
      .mockResolvedValueOnce({
        scope: { id: "personal" },
        snapshot_seq: 0,
        memories: [],
      })
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(project);
    await initialize();
    const session = useSession.getState();
    session.start("atlas");
    await vi.waitFor(() => expect(release).toBeDefined());
    session.edit("draft");
    release({ ...project, snapshot_seq: 1 });
    await vi.waitFor(() =>
      expect(useProjection.getState().current).toEqual(project),
    );
    expect(useSession.getState().chats[0].draft).toBe("draft");
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["personal", "atlas"])(
  "clears visible notices and ignores late extraction after switching chats in %s",
  async (scope) => {
    vi.resetModules();
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    vi.stubGlobal("navigator", { language: "en" });
    const { initialize } = await import("@desktop/chat/workspace");
    const { useSession } = await import("@desktop/chat/session");
    const { useMemoryNotice } =
      await import("@agent-runtime/memory/projection");
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      setInterval: vi.fn(),
    });
    vi.stubGlobal("document", { addEventListener: vi.fn() });
    let finishExtract!: (items: unknown[]) => void;
    try {
      useMemoryNotice.getState().clear();
      invoke.mockReset().mockImplementation((cmd: string) => {
        if (cmd === "load_workspace") {
          return Promise.resolve({ revision: 0, state: {}, chats: [] });
        }
        if (cmd === "memory_request") {
          return Promise.resolve({
            scope: { id: "personal" },
            snapshot_seq: 0,
            memories: [],
          });
        }
        if (cmd === "extract_turn_memories") {
          return new Promise((resolve) => {
            finishExtract = resolve;
          });
        }
        return Promise.resolve(undefined);
      });
      await initialize();
      const session = useSession.getState();
      session.complete(0, {
        question: "Remember this personal item",
        answer: "ok",
        model: "sample",
        extractionId: "ext-1",
      });
      await vi.waitFor(() => expect(finishExtract).toBeDefined());
      useMemoryNotice.getState().set([
        {
          id: "previous",
          title: "Old",
          body: "Old",
          kind: "decision",
          version: 1,
          chat: 0,
          step: 0,
          scopeId: "personal",
        },
      ]);
      session.start(scope);
      expect(useMemoryNotice.getState().items).toEqual([]);
      finishExtract([
        {
          id: "m-personal",
          kind: "decision",
          title: "Personal secret",
          body: "Personal secret",
          version: 1,
        },
      ]);
      await new Promise((r) => setTimeout(r, 20));
      expect(useMemoryNotice.getState().items).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
