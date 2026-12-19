import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Archive,
  Cpu,
  Plug,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { Scope } from "@agent-runtime/memory/client";
import { BackupSettings } from "@desktop/app/settings/BackupSettings";
import { McpSettings } from "@desktop/app/settings/McpSettings";
import { ModelSettings } from "@desktop/app/settings/ModelSettings";

export type SettingsTab = "models" | "general" | "mcp" | "backup";

export function SettingsDialog({
  open,
  initialTab,
  native,
  paused,
  togglePaused,
  space,
  backupBlocked,
  close,
}: {
  open: boolean;
  initialTab: SettingsTab;
  native: boolean;
  paused: boolean;
  togglePaused: () => void;
  space?: Scope;
  backupBlocked: boolean;
  close: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [tab, setTab] = useState<SettingsTab>(
    native ? initialTab : "general",
  );

  useEffect(() => {
    if (open) {
      setTab(native ? initialTab : "general");
    }
  }, [open, initialTab, native]);

  const tabs: { id: SettingsTab; label: string; icon: typeof Cpu }[] = native
    ? [
        { id: "models", label: t("tabModels"), icon: Cpu },
        { id: "general", label: t("tabGeneral"), icon: SlidersHorizontal },
        { id: "mcp", label: t("tabMcp"), icon: Plug },
        { id: "backup", label: t("tabBackup"), icon: Archive },
      ]
    : [{ id: "general", label: t("tabGeneral"), icon: SlidersHorizontal }];

  const currentTab = tabs.some((item) => item.id === tab) ? tab : tabs[0].id;
  const heading =
    tabs.find((item) => item.id === currentTab)?.label ?? t("settings");

  return (
    <div className="settings-shell">
      <aside className="settings-nav">
        <div className="settings-nav-title">{t("settings")}</div>
        <nav aria-label={t("settings")}>
          {tabs.map((item) => {
            const Icon = item.icon;
            const active = currentTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`settings-nav-item${active ? " active" : ""}`}
                aria-current={active ? "page" : undefined}
                onClick={() => setTab(item.id)}
              >
                <Icon size={15} aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      <div className="settings-main">
        <header className="settings-head">
          <h2>{heading}</h2>
          <button
            type="button"
            className="settings-close"
            aria-label={t("close")}
            onClick={close}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="settings-body">
          {!native && <p className="model-privacy">{t("previewPrivacy")}</p>}

          {currentTab === "models" && native && open && (
            <ModelSettings close={close} />
          )}

          {currentTab === "general" && (
            <section className="settings-pane">
              <p className="settings-subtitle">{t("generalSubtitle")}</p>
              <div className="settings-general-card">
                <label className="settings-row">
                  <span>{t("language")}</span>
                  <select
                    value={i18n.language}
                    onChange={(e) => {
                      localStorage.setItem("language", e.target.value);
                      void i18n.changeLanguage(e.target.value);
                    }}
                  >
                    <option value="zh-CN">简体中文</option>
                    <option value="en">English</option>
                  </select>
                </label>
                <label className="settings-row">
                  <span>{t("pause")}</span>
                  <input
                    type="checkbox"
                    checked={paused}
                    onChange={togglePaused}
                  />
                </label>
              </div>
            </section>
          )}

          {currentTab === "mcp" && native && open && (
            <section className="settings-pane">
              <p className="settings-subtitle">{t("mcpSubtitle")}</p>
              <McpSettings key={space?.id} space={space} />
            </section>
          )}

          {currentTab === "backup" && native && open && (
            <section className="settings-pane">
              <p className="settings-subtitle">{t("backupSubtitle")}</p>
              <BackupSettings blocked={backupBlocked} />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
