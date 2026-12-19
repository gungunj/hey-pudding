import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.hoisted(() => {
  const map = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => map.set(k, v),
      removeItem: (k: string) => map.delete(k),
      clear: () => map.clear(),
    },
    configurable: true,
  });
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue([]),
  isTauri: () => true,
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: vi.fn() },
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh-CN", changeLanguage: vi.fn() },
  }),
}));

import { ModelSettings } from "@desktop/app/settings/ModelSettings";
import { SettingsDialog } from "@desktop/app/settings/SettingsDialog";

it("renders only the active provider entry and an add-provider action without predefined cards", () => {
  const html = renderToStaticMarkup(<ModelSettings close={() => {}} />);
  expect(html).toContain("addProvider");
  expect(html.match(/<section class="model-card\b/g)?.length).toBe(1);
  expect(html).not.toContain("DeepSeek");
  expect(html).not.toContain("OpenAI");
});

it("renders the two-pane DSH-style settings navigation and close button", () => {
  const html = renderToStaticMarkup(
    <SettingsDialog
      open
      initialTab="models"
      native
      paused={false}
      togglePaused={() => {}}
      backupBlocked={false}
      close={() => {}}
    />,
  );
  expect(html).toContain("settings-nav");
  expect(html).toContain("tabModels");
  expect(html).toContain("tabGeneral");
  expect(html).toContain("tabMcp");
  expect(html).toContain("tabBackup");
  expect(html).toContain("settings-close");
});

it("renders the global memory extraction toggle outside provider cards", () => {
  const html = renderToStaticMarkup(<ModelSettings close={() => {}} />);
  expect(html).toContain("modelMemoryExtraction");
  expect(html).toContain("memoryExtractionHint");
  const cardStart = html.indexOf('<div class="model-cards">');
  expect(cardStart).toBeGreaterThan(-1);
  expect(html.indexOf("modelMemoryExtraction")).toBeLessThan(cardStart);
});
