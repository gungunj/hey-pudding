import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { NotebookPen, X } from "lucide-react";
import { day, type Source } from "./memory";
import { describe, type Memory } from "./records";
import { listNotes, resolveSource, title, type Note } from "../notes/notes";
import { useSession } from "../chat/session";
import { useDisk } from "../chat/workspace";

export function MemoryDialog({
  close,
  jump,
  openNote,
  initial,
}: {
  close: () => void;
  jump: (source: Source) => void;
  openNote: (note: Note) => void;
  initial: string;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const { trip, chats, memories, forget, forgetTrip } = useSession();
  const disk = useDisk();
  const [query, setQuery] = useState("");
  const [focus, setFocus] = useState(initial);
  const [notes, setNotes] = useState<Note[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
    void listNotes().then(setNotes, () => setFailed(true));
  }, []);
  const items = memories.map((m) => ({
    id: m.id,
    source: m.source,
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
      (i.id === "trip"
        ? chats.find((c) => c.id === i.source.chat)?.turns[i.source.step]
            ?.question
        : "")
    )
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const current = matches.find((i) => i.id === focus) ?? matches[0];
  const turn =
    current &&
    chats.find((c) => c.id === current.source.chat)?.turns[current.source.step];
  const linked = turn
    ? notes.filter((note) =>
        note.sources.some((s) => resolveSource(chats, s) === turn),
      )
    : [];
  return (
    <dialog
      className="memory-panel"
      ref={dialog}
      onClose={close}
      aria-labelledby="memory-title"
    >
      <div className="flex items-center justify-between">
        <h2 id="memory-title">
          {t("memory")} · {items.length}
        </h2>
        <button aria-label={t("close")} onClick={close}>
          <X />
        </button>
      </div>
      {disk.error && <p role="alert">{t(disk.error)}</p>}
      <input
        type="search"
        className="memory-search"
        aria-label={t("searchMemories")}
        placeholder={t("searchMemories")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {!current || !turn ? (
        <p role="status">{t(items.length ? "noMatches" : "emptyMemories")}</p>
      ) : (
        <div className="memory-content">
          <div className="memory-links">
            {matches.map((i) => (
              <button
                key={i.id}
                aria-pressed={i === current}
                onClick={() => setFocus(i.id)}
              >
                <small>{i.label}</small>
                <span>{i.text}</span>
              </button>
            ))}
          </div>
          <div className="memory-detail" key={current.id}>
            <h3>{current.label}</h3>
            <p>{current.record ? current.text : turn.question}</p>
            {!current.record && trip?.routeOpen && (
              <small>{t("openRoute")}</small>
            )}
            <button
              onClick={() => {
                close();
                jump(current.source);
              }}
            >
              {t("source")}
            </button>
            <MemoryActions
              record={current.record}
              disabled={!!disk.error}
              remove={() =>
                current.record ? forget(current.id) : forgetTrip()
              }
            />
            {failed && <p role="alert">{t("noteError")}</p>}
            {!!linked.length && <h3>{t("linkedNotes")}</h3>}
            {linked.map((note) => (
              <button
                key={note.id}
                onClick={() => {
                  close();
                  openNote(note);
                }}
              >
                <NotebookPen />
                {title(note.text) || t("library")}
              </button>
            ))}
          </div>
        </div>
      )}
    </dialog>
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
          onSubmit={(e) => {
            e.preventDefault();
            const saved = record
              ? moveEvent(record.id, start)
              : reschedule(start, end);
            setNotice(saved ? "datesSaved" : "invalidMemoryDate");
          }}
          onChange={() => setNotice("")}
        >
          <small>{zone}</small>
          <label>
            {t(record ? "eventDate" : "beginDate")}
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
              {t("endDate")}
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
          <p role="status">{!disabled && notice && t(notice)}</p>
        </form>
      )}
      {confirm && <p>{t("forgetHint")}</p>}
      <div className="flex mt-3">
        {confirm && (
          <button onClick={() => setConfirm(false)}>{t("cancel")}</button>
        )}
        <button
          className="forget"
          disabled={disabled}
          onClick={() => (confirm ? remove() : setConfirm(true))}
        >
          {t(record ? "forgetMemory" : "forgetTrip")}
        </button>
      </div>
    </>
  );
}
