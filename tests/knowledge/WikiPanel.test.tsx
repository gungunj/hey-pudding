import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Wiki } from "../../src/knowledge/WikiPanel";
import type { Contribution } from "../../src/knowledge/wiki";
const state: {
  records: Contribution[];
  pending: string[];
  errors: Record<string, string>;
} = { records: [], pending: [], errors: {} };
vi.mock("../../src/knowledge/wiki", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/knowledge/wiki")>()),
  useWiki: () => state,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count: number }) =>
      key + (options?.count ?? ""),
  }),
}));
it("renders one combined topic ahead of both originals and matches its synthesis", () => {
  const materials = ["a", "b"].map((id) => ({
    id,
    name: id + ".md",
    size: 10,
    kind: "text" as const,
  }));
  const overview = { sources: ["a", "b"], text: "Revised schedule" };
  Object.assign(state, {
    records: materials.map(({ id }) => ({
      source: id,
      model: "local",
      entries: [
        {
          title: "Trail",
          category: "Outdoors/Hiking",
          article: "## Trail map\n\n|Stop|Km|\n|---|---|\n|Bay|3|",
          summary: "Schedule",
          quote: "Source",
          overview: id === "a" ? overview : undefined,
        },
      ],
    })),
  });
  const render = (query: string) =>
    renderToStaticMarkup(
      <Wiki
        graph={false}
        search={() => {}}
        documents={() => {}}
        read={() => {}}
        materials={materials}
        query={query}
        open={() => {}}
      />,
    );
  const html = render("");
  expect(html.match(/lib-leaf/g)).toHaveLength(1);
  expect(html).toContain("wikiSources2");
  expect(html).toContain("Revised schedule");
  expect(html).toContain("b.md");
  expect(html).toContain("Hiking");
  expect(html).toContain("<table");
  expect(html).toContain('aria-current="page"');
  expect(render("revised")).toContain("Trail");
  expect(render("other")).not.toContain("lib-leaf");
});

it("ranks exact titles above body matches without replacing the open reader", () => {
  const file = { id: "a", name: "route.md", kind: "text" as const, size: 10 };
  state.records = [
    {
      source: file.id,
      model: "local",
      entries: ["Trail", "Bay road", "Bay"].map((title) => ({
        title,
        summary: "Walk to Bay",
        quote: "Source",
      })),
    },
  ];
  const html = renderToStaticMarkup(
    <Wiki
      materials={[file]}
      graph={false}
      query="bay"
      open={() => {}}
      read={() => {}}
      documents={() => {}}
      search={() => {}}
    />,
  );
  expect(html.indexOf('title="Bay"')).toBeGreaterThan(0);
  expect(html.indexOf('title="Bay"')).toBeLessThan(
    html.indexOf('title="Bay road"'),
  );
  expect(html.indexOf('title="Bay road"')).toBeLessThan(
    html.indexOf('title="Trail"'),
  );
  expect(html).toContain("<h1>Trail</h1>");
  expect(html).toContain('aria-label="clearFilter"');
});
