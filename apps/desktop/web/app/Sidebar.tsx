import { useContext, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  Network,
  NotebookPen,
  Plus,
  Search,
  SquarePen,
} from "lucide-react";
import { Character, Pose, statusLabel } from "../companion/Character";
import { useModel } from "@agent-runtime/pi/models";
import { chatTitle, type Chat } from "../chat/session";

type SidebarProps = {
  paused: boolean;
  current: "new" | "library" | "memory" | number;
  recent: Chat[];
  pendingCount: number;
  showLibrary: () => void;
  showSearch: () => void;
  inspect: () => void;
  openPending: () => void;
  newChat: () => void;
  resume: (id: number) => void;
  settings: ReactNode;
};

export function Sidebar({
  paused,
  current,
  recent,
  pendingCount,
  showLibrary,
  showSearch,
  inspect,
  openPending,
  newChat,
  resume,
  settings,
}: SidebarProps) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const pose = useContext(Pose);
  const run = useModel((s) => s.run);
  return (
    <aside id="workspace-sidebar">
      <button className="brand" onClick={newChat}>
        <Character />
        <span>
          Pudding
          <small role="status">
            {t(paused ? "pausedStatus" : statusLabel[pose])}
          </small>
        </span>
      </button>
      <button
        className={current === "new" ? "active" : ""}
        aria-current={current === "new" ? "page" : undefined}
        onClick={newChat}
      >
        <SquarePen />
        {t("newChat")}
      </button>
      <button onClick={showSearch}>
        <Search />
        {t("search")}
      </button>
      <button
        onClick={showLibrary}
        className={current === "library" ? "active" : ""}
        aria-current={current === "library" ? "page" : undefined}
      >
        <NotebookPen />
        {t("library")}
      </button>
      <div className="sidebar-memory-row">
        <button
          onClick={inspect}
          className={current === "memory" ? "active" : ""}
          aria-current={current === "memory" ? "page" : undefined}
        >
          <Network />
          <span>{t("memory")}</span>
        </button>
        {pendingCount > 0 && (
          <button
            className="pending-badge"
            aria-label={t("pendingBadgeLabel", { count: pendingCount })}
            title={t("pendingBadgeLabel", { count: pendingCount })}
            onClick={openPending}
          >
            {pendingCount > 99 ? "99+" : pendingCount}
          </button>
        )}
      </div>
      <div className="group">
        <button
          aria-expanded={expanded}
          aria-controls="recent"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronDown /> : <ChevronRight />}
          {t("recent")}
        </button>
        <button aria-label={t("newChat")} onClick={newChat}>
          <Plus />
        </button>
      </div>
      <nav id="recent" aria-label={t("recent")} hidden={!expanded}>
        {recent.map((c) => (
          <button
            key={c.id}
            className={current === c.id ? "active" : ""}
            onClick={() => resume(c.id)}
          >
            <span className="truncate">{chatTitle(c)}</span>
            {run?.chatId === c.id ? (
              <span
                className="run-dot"
                data-waiting={!!run.preview}
                role="img"
                aria-label={t(run.preview ? "awaiting" : "thinking")}
              />
            ) : c.draft ? (
              <small>{t("draftLabel")}</small>
            ) : (
              c.turns.at(-1)?.created && (
                <small>
                  {new Date(c.turns.at(-1)!.created!).toLocaleDateString(
                    i18n.language,
                    { month: "numeric", day: "numeric" },
                  )}
                </small>
              )
            )}
          </button>
        ))}
        {!recent.length && <small>{t("empty")}</small>}
      </nav>
      <div className="mt-auto">{settings}</div>
    </aside>
  );
}
