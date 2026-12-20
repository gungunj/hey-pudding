import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const mockSessionState: Record<string, unknown> = {
  chats: [],
  selected: 0,
  memories: [],
  trip: undefined,
  forget: () => {},
};

vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
vi.stubGlobal("navigator", { language: "en" });
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => false,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => null,
}));
vi.mock("@desktop/chat/session", () => ({
  scopeOf: (s: { chats: { id: number; scope?: string }[]; selected: number }) =>
    s.chats.find((c) => c.id === s.selected)?.scope ?? "personal",
  useSession: (selector?: (s: Record<string, unknown>) => unknown) =>
    selector ? selector(mockSessionState) : mockSessionState,
}));
vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, opts?: { version?: number; count?: number }) =>
        opts?.version !== undefined
          ? `${key}:v${opts.version}`
          : opts?.count !== undefined
            ? `${key}:${opts.count}`
            : key,
    }),
  };
});

const { TurnPanel } = await import("@desktop/chat/TurnPanel");

it("renders three distinct sections and hides body for forgotten or unavailable versions", () => {
  Object.assign(mockSessionState, {
    chats: [
      {
        id: 0,
        draft: "",
        turns: [
          {
            question: "What did we decide?",
            answer: "We chose SQLite.",
            model: "sample",
            created: 1,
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
                  id: "forgotten-id",
                  scopeId: "personal",
                  category: "decision",
                  version: 1,
                },
              ],
            },
          },
        ],
      },
    ],
    selected: 0,
    memories: [
      {
        id: "drifted",
        category: "decision",
        text: "DO_NOT_LEAK_NEW_BODY",
        version: 2,
      },
    ],
    trip: undefined,
  });
  const html = renderToStaticMarkup(
    <TurnPanel
      point={{ chat: 0, step: 0, created: 1 }}
      close={() => {}}
      jump={() => {}}
      inspect={() => {}}
      openMemory={() => {}}
      edit={() => {}}
      editing={false}
    />,
  );
  expect(html).toContain(">sentToModel<");
  expect(html).toContain(">localOnly<");
  expect(html).toContain(">turnMemoryChanges<");
  expect(html).toContain("versionUnavailable:v1");
  expect(html).toContain("forgottenVersion");
  expect(html).not.toContain("DO_NOT_LEAK_NEW_BODY");
});

it("shows nothingSentToModel for local-only replies", () => {
  Object.assign(mockSessionState, {
    chats: [
      {
        id: 0,
        draft: "",
        turns: [
          {
            question: "Recall?",
            answer: "- SQLite",
            local: true,
            created: 1,
            memoryIds: ["m1"],
            context: {
              localBasis: {
                memories: [
                  {
                    id: "m1",
                    scopeId: "personal",
                    category: "decision",
                    version: 1,
                  },
                ],
              },
            },
          },
        ],
      },
    ],
    selected: 0,
    memories: [{ id: "m1", category: "decision", text: "SQLite", version: 1 }],
    trip: undefined,
  });
  const html = renderToStaticMarkup(
    <TurnPanel
      point={{ chat: 0, step: 0, created: 1 }}
      close={() => {}}
      jump={() => {}}
      inspect={() => {}}
      openMemory={() => {}}
      edit={() => {}}
      editing={false}
    />,
  );
  expect(html).toContain("nothingSentToModel");
  expect(html).toContain("localAnswerBasis");
  expect(html).toContain("SQLite");
});

it("disables undo without an exact change receipt instead of offering deletion", () => {
  Object.assign(mockSessionState, {
    chats: [
      {
        id: 0,
        draft: "",
        turns: [{ question: "DB?", answer: "SQLite", created: 1 }],
      },
    ],
    selected: 0,
    memories: [
      {
        id: "db",
        category: "decision",
        text: "SQLite",
        version: 2,
        source: { chat: 0, step: 0 },
      },
    ],
    trip: undefined,
  });
  const html = renderToStaticMarkup(
    <TurnPanel
      point={{ chat: 0, step: 0, created: 1 }}
      close={() => {}}
      jump={() => {}}
      inspect={() => {}}
      openMemory={() => {}}
      edit={() => {}}
      editing={false}
    />,
  );
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="undoCapture"/);
});
