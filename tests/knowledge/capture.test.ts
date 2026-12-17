import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const { capturePayload, extractUrlFromText } =
  await import("../../src/knowledge/capture");

beforeEach(() => {
  invoke.mockReset();
});

describe("capture", () => {
  it("extracts http(s) URLs from uri-list and plain text while ignoring comments", () => {
    expect(
      extractUrlFromText("# bookmark comment\nhttps://example.com/guide\n"),
    ).toBe("https://example.com/guide");
    expect(extractUrlFromText("not a url")).toBeUndefined();
    expect(extractUrlFromText("file:///etc/passwd")).toBeUndefined();
  });

  it("captures URLs and files via Tauri commands", async () => {
    invoke.mockResolvedValueOnce({ id: "u1", name: "Guide.md" });
    const urlRes = await capturePayload({
      kind: "url",
      url: "https://example.com/guide",
    });
    expect(urlRes).toEqual({ id: "u1", name: "Guide.md" });
    expect(invoke).toHaveBeenCalledWith("import_url", {
      url: "https://example.com/guide",
    });

    invoke.mockResolvedValueOnce("f1");
    const fileRes = await capturePayload({
      kind: "file",
      name: "notes.md",
      encoded: "aGVsbG8=",
    });
    expect(fileRes).toEqual({ id: "f1", name: "notes.md" });
    expect(invoke).toHaveBeenCalledWith("import_material", {
      name: "notes.md",
      encoded: "aGVsbG8=",
    });
  });
});

it("saves dropped files and URLs without cloud indexing by default", async () => {
  const profile = {
    provider: "openai" as const,
    model: "example",
    base: "https://api.openai.com/v1",
  };
  invoke
    .mockResolvedValueOnce("f")
    .mockResolvedValueOnce({ id: "u", name: "Guide" });
  await capturePayload(
    { kind: "file", name: "local.txt", encoded: "YQ==" },
    profile,
  );
  await capturePayload({ kind: "url", url: "https://example.com" }, profile);
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
    "import_material",
    "import_url",
  ]);
});
