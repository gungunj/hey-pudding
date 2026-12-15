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
const { useModel, saveProfile, loadProfile, submitModel, stop, generate } =
  await import("./models");
const { useSession } = await import("./session");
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
      expect(useModel.getState().run?.answer).toBe("first");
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
