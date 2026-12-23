import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
vi.stubGlobal("navigator", { language: "en" });
vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, opts?: { count?: number }) =>
        opts?.count !== undefined ? `${key}:${opts.count}` : key,
      i18n: { language: "en" },
    }),
  };
});

vi.mock("@agent-runtime/pi/models", () => ({
  useModel: (selector: (s: { run?: undefined }) => unknown) => selector({}),
}));

const { Sidebar } = await import("@desktop/app/Sidebar");
const { RetrievalGraph } = await import("@desktop/chat/RetrievalGraph");
const { MemoryCanvas } = await import("@desktop/memory/MemoryCanvas");

it("renders unified navigation without standalone Home or pending badge", () => {
  const html = renderToStaticMarkup(
    <Sidebar
      paused={false}
      current="new"
      recent={[]}
      pendingCount={3}
      showLibrary={() => {}}
      showSearch={() => {}}
      inspect={() => {}}
      openPending={() => {}}
      newChat={() => {}}
      resume={() => {}}
      retrievalGraph={<div data-testid="retrieval-graph">graph</div>}
      settings={<span>settings</span>}
    />,
  );
  expect(html).not.toContain(">home<");
  expect(html).not.toContain(">capabilities<");
  expect(html).toContain(">newChat<");
  expect(html).toContain(">search<");
  expect(html).toContain(">library<");
  expect(html).toContain(">memory<");
  expect(html).not.toContain("pending-badge");
  expect(html).toContain('data-testid="retrieval-graph"');
});

it("renders RetrievalGraph with matched memory and wiki nodes", () => {
  const html = renderToStaticMarkup(
    <RetrievalGraph
      searching={false}
      activeTurn={{
        question: "Atlas 用什么数据库？",
        answer: "SQLite",
        context: {
          sent: [
            {
              kind: "memory",
              id: "m1",
              scopeId: "personal",
              category: "decision",
              version: 1,
            },
            {
              kind: "wiki",
              title: "Atlas 架构",
              version: 1,
            },
          ],
        },
      }}
      recentMemories={[
        {
          id: "m1",
          category: "decision",
          text: "Atlas 使用 SQLite",
        },
      ]}
      newItems={[]}
      spaceName="Personal"
      onSelectMemory={() => {}}
    />,
  );
  expect(html).toContain("retrieval-graph-svg");
  expect(html).toContain("retrievalGraphActive:2");
  expect(html).toContain("Atlas 架构");
  expect(html).toContain('role="button"');
  expect(html).toContain('tabindex="0"');
});

it("renders MemoryCanvas with keyboard-focusable nodes and pagination button", () => {
  const html = renderToStaticMarkup(
    <MemoryCanvas
      hits={[
        {
          outbound: true,
          memory_id: "m1",
          version: 1,
          title: "Atlas SQLite",
          excerpt: "Atlas uses SQLite",
          kind: "decision",
          confirmation: "confirmed",
          citations: [],
        },
      ]}
      selectedId="m1"
      hasMore
      onLoadMore={() => {}}
      onSelect={() => {}}
    />,
  );
  expect(html).toContain('role="button"');
  expect(html).toContain('tabindex="0"');
  expect(html).toContain('aria-label="Atlas uses SQLite"');
  expect(html).toContain("moreClaims");
});
