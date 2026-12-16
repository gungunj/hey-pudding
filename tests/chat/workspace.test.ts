import { expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.stubGlobal("localStorage", { getItem: () => null });
const { initialize, useDisk } = await import("../../src/chat/workspace");
const { useSession } = await import("../../src/chat/session");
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
