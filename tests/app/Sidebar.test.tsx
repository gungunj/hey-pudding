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

it("renders unified navigation without standalone Home and shows pending badge", () => {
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
      settings={<span>settings</span>}
    />,
  );
  expect(html).not.toContain(">home<");
  expect(html).not.toContain(">capabilities<");
  expect(html).toContain(">newChat<");
  expect(html).toContain(">search<");
  expect(html).toContain(">library<");
  expect(html).toContain(">memory<");
  expect(html).toContain("pending-badge");
  expect(html).toContain("pendingBadgeLabel:3");
});

it("hides pending badge when pendingCount is zero", () => {
  const html = renderToStaticMarkup(
    <Sidebar
      paused={false}
      current="memory"
      recent={[]}
      pendingCount={0}
      showLibrary={() => {}}
      showSearch={() => {}}
      inspect={() => {}}
      openPending={() => {}}
      newChat={() => {}}
      resume={() => {}}
      settings={<span>settings</span>}
    />,
  );
  expect(html).not.toContain("pending-badge");
});
