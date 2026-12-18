import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  NotebookPen,
  PanelLeft,
  Search,
  Trash2,
} from "lucide-react";
import { day, type Source } from "@agent-runtime/memory/memory";
import { describe, type Memory } from "@agent-runtime/memory/records";
import { listNotes, resolveSource, title, type Note } from "../notes/notes";
import { useSession } from "../chat/session";
import { useDisk } from "../chat/workspace";

export function MemoryDialog({
  menu,
  jump,
  openNote,
  initial,
}: {
  menu: () => void;
  close: () => void;
  jump: (source: Source) => void;
  openNote: (note: Note) => void;
  initial: string;
  autoEdit?: boolean;
}) {
  const { t } = useTranslation();
  const { trip, chats, memories, forget, forgetTrip } = useSession();
  const disk = useDisk();
  const [query, setQuery] = useState("");
  const [focus, setFocus] = useState(initial);
  const [notes, setNotes] = useState<Note[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFocus(initial);
  }, [initial]);

  useEffect(() => {
    let live = true;
    void listNotes().then(
      (list) => {
        if (live) setNotes(list);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const items = memories.map((m) => ({
    id: m.id,
    source: m.source as Source | undefined,
    label: t(m.category),
    text: describe(m),
    record: m as Memory | undefined,
  }));
  if (trip?.confirmed)
    items.unshift({
      id: "trip",
      source: trip.source,
      label: t("tripEvent"),
      text: trip.start + " – " + trip.end,
      record: undefined,
    });
  const matches = items.filter((i) =>
    (
      i.label +
      " " +
      i.text +
      " " +
      (i.id === "trip" && i.source
        ? chats.find((c) => c.id === i.source!.chat)?.turns[i.source!.step]
            ?.question
        : "")
    )
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const current = matches.find((i) => i.id === focus) ?? matches[0];
  const turn =
    current?.source &&
    chats.find((c) => c.id === current.source!.chat)?.turns[current.source!.step];
  const linked = turn
    ? notes.filter((note) =>
        note.sources.some((s) => resolveSource(chats, s) === turn),
      )
    : [];

  return (
    <section className="memory-view" aria-labelledby="memory-title">
      <header className="memory-header" data-tauri-drag-region>
        <button
          className="drawer"
          title={t("sidebar")}
          aria-label={t("sidebar")}
          onClick={menu}
        >
          <PanelLeft />
        </button>
        <h2 id="memory-title">{t("memory")}</h2>
        <span className="memory-count">{items.length}</span>
      </header>
      {disk.error && (
        <div className="memory-toast" role="alert">
          {t(disk.error)}
        </div>
      )}
      <div className="memory-workspace">
        <aside className="memory-list-pane">
          <div className="memory-search-box">
            <Search size={15} />
            <input
              type="search"
              aria-label={t("searchMemories")}
              placeholder={t("searchMemories")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="memory-list">
            {matches.map((i) => (
              <button
                key={i.id}
                className="memory-item"
                aria-pressed={i === current}
                onClick={() => setFocus(i.id)}
              >
                <div className="memory-item-meta">
                  <span>{i.label}</span>
                </div>
                <p>{i.text}</p>
              </button>
            ))}
            {!matches.length && (
              <p className="memory-empty">
                {t(items.length ? "noMatches" : "emptyMemories")}
              </p>
            )}
          </div>
        </aside>
        <div className="memory-detail-pane">
          {current && turn ? (
            <div className="memory-detail" key={current.id}>
              <div className="memory-detail-meta">
                <span className="memory-badge">{current.label}</span>
              </div>
              <p className="memory-body">
                {current.record ? current.text : turn.question}
              </p>
              {!current.record && trip?.routeOpen && (
                <small className="memory-muted">{t("openRoute")}</small>
              )}
              <section className="memory-section">
                <h3>{t("claimEvidence")}</h3>
                <div className="evidence-card">
                  <div className="evidence-card-head">
                    <small>{t("source")}</small>
                    <button
                      className="btn-link"
                      onClick={() => current.source && jump(current.source)}
                    >
                      {t("jumpToChat")}
                      <ArrowUpRight size={13} />
                    </button>
                  </div>
                  <p className="evidence-quote">{turn.question}</p>
                </div>
              </section>
              {failed && <p role="alert">{t("noteError")}</p>}
              {!!linked.length && (
                <section className="memory-section">
                  <h3>{t("linkedNotes")}</h3>
                  <div className="memory-note-links">
                    {linked.map((note) => (
                      <button
                        key={note.id}
                        className="btn-secondary"
                        onClick={() => openNote(note)}
                      >
                        <NotebookPen size={14} />
                        {title(note.text) || t("library")}
                      </button>
                    ))}
                  </div>
                </section>
              )}
              <MemoryActions
                record={current.record}
                disabled={!!disk.error}
                remove={() =>
                  current.record ? forget(current.id) : forgetTrip()
                }
              />
            </div>
          ) : (
            <div className="memory-empty-detail">
              <p>{t(items.length ? "noMatches" : "emptyMemories")}</p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function MemoryActions({
  record,
  disabled,
  remove,
}: {
  record?: Memory;
  disabled: boolean;
  remove: () => void;
}) {
  const { t } = useTranslation();
  const { trip, reschedule, moveEvent } = useSession();
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState("");
  const [start, setStart] = useState(
    record ? (record.due ?? "") : (trip?.start ?? ""),
  );
  const [end, setEnd] = useState(trip?.end ?? "");
  const zone = record
    ? (record.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
    : trip!.zone;
  const today = day(zone);
  return (
    <>
      {(!record || record.category === "event") && (
        <form
          className="memory-date-form"
          onSubmit={(e) => {
            e.preventDefault();
            const saved = record
              ? moveEvent(record.id, start)
              : reschedule(start, end);
            setNotice(saved ? "datesSaved" : "invalidMemoryDate");
          }}
          onChange={() => setNotice("")}
        >
          <div className="memory-date-fields">
            <label>
              <span>{t(record ? "eventDate" : "beginDate")}</span>
              <input
                required
                type="date"
                min={record ? today : undefined}
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
            </label>
            {!record && (
              <label>
                <span>{t("endDate")}</span>
                <input
                  type="date"
                  required
                  min={start > today ? start : today}
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </label>
            )}
            <button
              className="btn-secondary"
              disabled={
                disabled ||
                confirm ||
                !start ||
                (record
                  ? start === record.due
                  : start === trip?.start && end === trip?.end)
              }
            >
              {t("changeDates")}
            </button>
          </div>
          <small className="memory-muted">{zone}</small>
          {!disabled && notice && <p role="status">{t(notice)}</p>}
        </form>
      )}
      <footer className="memory-footer">
        {confirm ? (
          <div className="memory-forget-confirm">
            <p>{t("forgetHint")}</p>
            <div className="memory-action-row">
              <button
                className="btn-danger"
                disabled={disabled}
                onClick={remove}
              >
                {t(record ? "forgetMemory" : "forgetTrip")}
              </button>
              <button className="btn-ghost" onClick={() => setConfirm(false)}>
                {t("cancel")}
              </button>
            </div>
          </div>
        ) : (
          <button
            className="forget"
            disabled={disabled}
            onClick={() => setConfirm(true)}
          >
            <Trash2 size={14} />
            {t(record ? "forgetMemory" : "forgetTrip")}
          </button>
        )}
      </footer>
    </>
  );
}
