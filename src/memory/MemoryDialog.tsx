import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Map, MessageCircle, NotebookPen, X } from "lucide-react";
import { day, type Source } from "./memory";
import { listNotes, resolveSource, title, type Note } from "../notes/notes";
import { useSession } from "../chat/session";
import { useDisk } from "../chat/workspace";

export function MemoryDialog({
  close,
  jump,
  openNote,
}: {
  close: () => void;
  jump: (source: Source) => void;
  openNote: (note: Note) => void;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const { trip, chats, reschedule, forgetTrip } = useSession();
  const disk = useDisk();
  const [start, setStart] = useState(trip?.start ?? "");
  const [end, setEnd] = useState(trip?.end ?? "");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);
  const [failed, setFailed] = useState(false);
  const [focus, setFocus] = useState("trip");
  const turn =
    trip &&
    chats.find((c) => c.id === trip.source.chat)?.turns[trip.source.step];
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    if (trip?.confirmed) void listNotes().then(setNotes, () => setFailed(true));
  }, [trip?.confirmed]);
  const linked = turn
    ? notes.filter((note) =>
        note.sources.some((s) => resolveSource(chats, s) === turn),
      )
    : [];
  const selected = linked.find((n) => n.id === focus);
  function node(id: string) {
    return {
      "aria-pressed": focus === id,
      className:
        focus === "source" || id === "source" || focus === id ? "" : "distant",
      onClick: () => {
        setFocus(id);
        setConfirm(false);
        setNotice("");
      },
    };
  }
  return (
    <dialog
      className="memory-panel"
      ref={dialog}
      onClose={close}
      aria-labelledby="memory-title"
    >
      <div className="flex items-center">
        <h2 id="memory-title">{t("memory")}</h2>
        <button aria-label={t("close")} onClick={close}>
          <X />
        </button>
      </div>
      {disk.error && <p role="alert">{t(disk.error)}</p>}
      {!trip?.confirmed || !turn ? (
        <p role="status">{t("noTrip")}</p>
      ) : (
        <div className="memory-content">
          <div className="memory-links">
            <button {...node("trip")}>
              <Map />
              {t("tripEvent")}
            </button>
            <div className="branch">
              <button {...node("source")}>
                <MessageCircle />
                {t("source")}
              </button>
              {linked.map((note) => (
                <div key={note.id} className="branch">
                  <button {...node(note.id)} title={title(note.text)}>
                    <NotebookPen />
                    <span className="truncate">
                      {title(note.text) || t("library")}
                    </span>
                  </button>
                </div>
              ))}
            </div>
            {failed && <p role="alert">{t("noteError")}</p>}
          </div>
          <div className="memory-detail">
            {selected ? (
              <>
                <h3>{t("linkedNotes")}</h3>
                <p>{selected.text.slice(0, 240)}</p>
                <button
                  onClick={() => {
                    close();
                    openNote(selected);
                  }}
                >
                  {t("library")}
                </button>
              </>
            ) : focus === "source" ? (
              <>
                <h3>{t("source")}</h3>
                <p>{turn.question}</p>
                <button
                  onClick={() => {
                    close();
                    jump(trip.source);
                  }}
                >
                  {t("source")}
                </button>
              </>
            ) : (
              <>
                <h3>{t("tripEvent")}</h3>
                <p>{turn.question}</p>
                {trip.routeOpen && <small>{t("openRoute")}</small>}
                <small>{trip.zone}</small>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setNotice(
                      reschedule(start, end) ? "datesSaved" : "invalidDates",
                    );
                  }}
                  onChange={() => setNotice("")}
                >
                  <label>
                    {t("beginDate")}
                    <input
                      required
                      type="date"
                      value={start}
                      onChange={(e) => setStart(e.target.value)}
                    />
                  </label>
                  <label>
                    {t("endDate")}
                    <input
                      required
                      type="date"
                      min={start > day(trip.zone) ? start : day(trip.zone)}
                      value={end}
                      onChange={(e) => setEnd(e.target.value)}
                    />
                  </label>
                  <p role="status">{notice && !disk.error && t(notice)}</p>
                  <button
                    disabled={
                      !!disk.error ||
                      confirm ||
                      (trip.start === start && trip.end === end)
                    }
                  >
                    {t("changeDates")}
                  </button>
                </form>
                {confirm && <p>{t("forgetHint")}</p>}
                <div className="flex mt-3">
                  {confirm && (
                    <button onClick={() => setConfirm(false)}>
                      {t("cancel")}
                    </button>
                  )}
                  <button
                    className="forget"
                    disabled={!!disk.error}
                    onClick={() => (confirm ? forgetTrip() : setConfirm(true))}
                  >
                    {t("forgetTrip")}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}
