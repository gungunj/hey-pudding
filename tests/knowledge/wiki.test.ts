import { expect, it, vi } from "vitest";
import {
  wikiPages,
  updateWiki,
  useWiki,
  cancelWiki,
  retireWikiJobs,
} from "../../src/knowledge/wiki";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const entry = (title: string, summary: string) => ({
  title,
  summary,
  quote: summary + "!",
});
const first = {
  source: "a",
  model: "local",
  entries: [entry("Trail", "closed"), entry("Boat", "open")],
};
const second = {
  source: "b",
  model: "local",
  entries: [entry(" trail ", "open")],
};
it("combines topics without losing competing claims, and drops stale backlinks", () => {
  const pages = wikiPages([first, second]);
  expect(pages.size).toBe(2);
  expect(pages.get("trail")?.claims.map((c) => c.source)).toEqual(["a", "b"]);
  expect(pages.get("trail")?.links.has("boat")).toBe(true);
  expect(pages.get("boat")?.links.has("trail")).toBe(true);
  expect(wikiPages([second]).get("trail")?.links.size).toBe(0);
});
const localProfile = {
  provider: "ollama" as const,
  base: "http://127.0.0.1:11434/v1",
  model: "qwen2.5:7b",
};
const cloudProfile = {
  provider: "deepseek" as const,
  base: "https://api.deepseek.com",
  model: "deepseek-chat",
};
it("queues one update per source for active local or cloud profiles and can undo without deleting the original", async () => {
  const call = vi.mocked(invoke);
  call.mockReset();
  useWiki.setState({ records: [], pending: [], errors: {}, failed: false });
  call
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce([first])
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce([first, second]);
  expect(
    updateWiki("demo-skip", { provider: "demo", base: "", model: "" }),
  ).toBeUndefined();
  const initial = updateWiki("a", localProfile);
  expect(updateWiki("a", localProfile)).toBeUndefined();
  await Promise.all([initial, updateWiki("b", cloudProfile, "confirmed")]);
  expect(call.mock.calls.map(([cmd]) => cmd)).toEqual([
    "index_wiki",
    "list_wiki",
    "index_wiki",
    "list_wiki",
  ]);
  expect(call.mock.calls[0]).toEqual([
    "index_wiki",
    {
      id: "a",
      profile: localProfile,
      token: expect.any(String),
      approvedBase: null,
    },
  ]);
  expect(call.mock.calls[2]).toEqual([
    "index_wiki",
    {
      id: "b",
      profile: cloudProfile,
      token: expect.any(String),
      approvedBase: cloudProfile.base,
    },
  ]);
  call.mockResolvedValueOnce(null).mockResolvedValueOnce([second]);
  await updateWiki("a", cloudProfile, "undo");
  expect(useWiki.getState().records).toEqual([second]);
  expect(call.mock.calls[4]).toEqual(["undo_wiki", { id: "a" }]);
});

it("preserves credential errors from cloud Wiki indexing", async () => {
  const call = vi.mocked(invoke);
  call.mockReset();
  useWiki.setState({ records: [], pending: [], errors: {}, failed: false });
  call.mockRejectedValueOnce("sessionKeyMissing");
  await updateWiki("c", cloudProfile, "confirmed");
  expect(useWiki.getState().errors.c).toBe("sessionKeyMissing");
});

it("withdraws an overview when any contributing document disappears", () => {
  const overview = { sources: ["b", "a"], text: "Opening times differ." };
  const merged = { ...second, entries: [{ ...second.entries[0], overview }] };
  expect(wikiPages([merged, first]).get("trail")?.overview).toEqual(overview);
  expect(wikiPages([merged]).get("trail")?.overview).toBeUndefined();
});

it("keeps mentions and true backlinks separate from shared sources", () => {
  const pages = wikiPages([
    first,
    {
      source: "c",
      model: "local",
      entries: [
        { ...entry("Weather", "Storms"), article: "Boat may stop operating." },
      ],
    },
  ]);
  expect([...pages.get("boat")!.backlinks]).toEqual(["weather"]);
  expect([...pages.get("weather")!.mentions]).toEqual(["boat"]);
  expect(pages.get("boat")!.backlinks.has("trail")).toBe(false);
});

it("keeps cloud imports local by default even with automatic chat lookup", async () => {
  const call = vi.mocked(invoke).mockReset();
  useWiki.setState({ records: [], pending: [], errors: {} });
  expect(
    updateWiki("private", { ...cloudProfile, autoRefs: true }),
  ).toBeUndefined();
  expect(call).not.toHaveBeenCalled();
  const profile = { ...cloudProfile, autoWiki: true };
  call.mockResolvedValueOnce(null).mockResolvedValueOnce([]);
  await updateWiki("allowed", profile);
  expect(call).toHaveBeenCalledWith("index_wiki", {
    id: "allowed",
    profile,
    token: expect.any(String),
    approvedBase: profile.base,
  });
});

it("drops queued work, stops running cloud jobs and rejects stale imports after settings change", async () => {
  const call = vi.mocked(invoke).mockReset();
  const profile = { ...cloudProfile, autoWiki: true };
  let stop!: () => void;
  call
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          stop = () => reject("wikiCancelled");
        }),
    )
    .mockImplementationOnce(async () => {
      stop();
    });
  const running = updateWiki("running", profile);
  const queued = updateWiki("queued", profile);
  const removed = updateWiki("removed", profile);
  cancelWiki("removed");
  await Promise.resolve();
  retireWikiJobs(profile);
  await Promise.all([running, queued, removed]);
  expect(updateWiki("late", profile)).toBeUndefined();
  expect(call.mock.calls.map(([cmd]) => cmd)).toEqual([
    "index_wiki",
    "cancel_wiki",
  ]);
  expect(call.mock.calls[1][1]).toEqual({
    token: (call.mock.calls[0][1] as { token: string }).token,
  });
  expect(useWiki.getState().pending).toEqual([]);
  expect(useWiki.getState().errors.running).toBe("");
});
