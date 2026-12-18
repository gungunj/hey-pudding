import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Chat } from "../chat/session";
import type { Source } from "@agent-runtime/memory/memory";
import { describe, type Memory } from "@agent-runtime/memory/records";

export function RecallStrip({
  items,
  chats,
  onInspect,
  onJump,
}: {
  items: Memory[];
  chats: Chat[];
  onInspect: (id: string) => void;
  onJump: (source: Source) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  const first = items[0];
  return (
    <div className="recall-strip">
      <button
        className="recall-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span className="truncate">
          {items.length === 1
            ? t("recalledOne", {
                category: t(first.category),
                text: describe(first),
              })
            : t("recalledMany", { count: items.length })}
        </span>
      </button>
      {open && (
        <div className="recall-list">
          {items.map((m) => {
            const quote =
              m.source &&
              chats.find((c) => c.id === m.source!.chat)?.turns[m.source!.step]
                ?.question;
            return (
              <div className="recall-card" key={m.id}>
                <div className="recall-card-head">
                  <small>{t(m.category)}</small>
                  <div className="recall-card-actions">
                    <button onClick={() => onInspect(m.id)}>
                      {t("inspectMemory")}
                    </button>
                    {m.source && (
                      <button onClick={() => onJump(m.source!)}>
                        {t("jumpToChat")}
                      </button>
                    )}
                  </div>
                </div>
                <p>{describe(m)}</p>
                {quote && <small className="recall-quote">{quote}</small>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
