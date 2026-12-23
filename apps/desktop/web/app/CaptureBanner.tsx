import { Inbox, Sparkles, Undo2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Profile } from "@agent-runtime/pi/models";
import type { MemoryNoticeItem } from "@agent-runtime/memory/projection";
import { Character } from "../companion/Character";
import { automaticWiki } from "../knowledge/wikiPolicy";

export type CaptureNotice = {
  busy?: boolean;
  name?: string;
  id?: string;
  error?: string;
};

export function CaptureBar({
  notice,
  onUndo,
  onDismiss,
}: {
  notice?: CaptureNotice;
  onUndo: (id: string) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  if (!notice) return null;
  return (
    <div className="capture-bar" role={notice.error ? "alert" : "status"}>
      <Inbox size={15} />
      <span className="truncate">
        {notice.busy
          ? t("capturingSource")
          : notice.error
            ? t(notice.error)
            : t("capturedSource", { name: notice.name })}
      </span>
      {notice.id && (
        <button onClick={() => onUndo(notice.id!)}>
          <Undo2 size={14} />
          {t("undoCapture")}
        </button>
      )}
      {!notice.busy && (
        <button aria-label={t("close")} onClick={onDismiss}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}

export function MemoryNoticeBar({
  items,
  onView,
  onUndo,
  onConfirm,
  onReject,
  onDismiss,
}: {
  items: MemoryNoticeItem[];
  onView: (id: string) => void;
  onUndo: (items: MemoryNoticeItem[]) => void;
  onConfirm?: (items: MemoryNoticeItem[]) => void;
  onReject?: (items: MemoryNoticeItem[]) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  if (!items.length) return null;
  const pendingItems = items.filter((i) => i.pending);
  const isPending = pendingItems.length > 0;
  return (
    <div
      className={`capture-bar${isPending ? " capture-bar-unsure" : ""}`}
      role="status"
    >
      <Sparkles size={15} />
      <span className="truncate">
        {isPending
          ? pendingItems.length === 1
            ? t("memoryUnsureOne", { title: pendingItems[0].title })
            : t("memoryUnsureMany", {
                count: pendingItems.length,
                title: pendingItems[0].title,
              })
          : items.length === 1
            ? t("memoryCapturedOne", { title: items[0].title })
            : t("memoryCapturedMany", {
                count: items.length,
                title: items[0].title,
              })}
      </span>
      {isPending && onConfirm && onReject ? (
        <>
          <button
            className="capture-bar-primary"
            onClick={() => onConfirm(pendingItems)}
          >
            {t("acceptInlineMemory")}
          </button>
          <button onClick={() => onReject(pendingItems)}>
            {t("dismissInlineMemory")}
          </button>
        </>
      ) : (
        <>
          <button onClick={() => onView(items[0].id)}>{t("viewMemory")}</button>
          <button onClick={() => onUndo(items)}>
            <Undo2 size={14} />
            {t("undoMemory")}
          </button>
        </>
      )}
      <button aria-label={t("close")} onClick={onDismiss}>
        <X size={14} />
      </button>
    </div>
  );
}

export function CaptureTray({
  visible,
  wikiProfile,
}: {
  visible: boolean;
  wikiProfile?: Profile;
}) {
  const { t } = useTranslation();
  if (!visible) return null;
  return (
    <div className="chat-tray" aria-live="polite">
      <Character still />
      <div className="chat-tray-dish">
        <Inbox size={20} />
        <div>
          <strong>{t("trayDrop")}</strong>
          <small>
            {automaticWiki(wikiProfile) && wikiProfile.provider !== "ollama"
              ? t("wikiAutoHint", { model: wikiProfile.model })
              : t("chatTrayHint")}
          </small>
        </div>
      </div>
    </div>
  );
}
