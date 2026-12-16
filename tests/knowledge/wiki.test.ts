import { expect, it, vi } from "vitest";
import { wikiPages, updateWiki, useWiki } from "../../src/knowledge/wiki";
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
it("queues one local update per source and can undo without deleting the original", async () => {
  const call = vi.mocked(invoke);
  call
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce([first])
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce([first, second]);
  const initial = updateWiki("a", "local");
  expect(updateWiki("a", "local")).toBeUndefined();
  await Promise.all([initial, updateWiki("b", "local")]);
  expect(call.mock.calls.map(([cmd]) => cmd)).toEqual([
    "index_wiki",
    "list_wiki",
    "index_wiki",
    "list_wiki",
  ]);
  call.mockResolvedValueOnce(null).mockResolvedValueOnce([second]);
  await updateWiki("a", "local", true);
  expect(useWiki.getState().records).toEqual([second]);
  expect(call.mock.calls[4]).toEqual(["undo_wiki", { id: "a" }]);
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
