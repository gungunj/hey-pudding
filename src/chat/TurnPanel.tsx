import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, FileText, Map, X } from "lucide-react";
import { Markdown } from "../shared/Markdown";
import { useSession } from "./session";
import { listNotes, title, turnLinks, type Citation, type Note } from "../notes/notes";
import type { Source } from "../memory/memory";

export function TurnPanel({
  point,
  close,
  jump,
  inspect,
  edit,
  editing,
}: {
  point: Citation;
  close: () => void;
  jump: (s: Source) => void;
  inspect: () => void;
  edit: (n: Note) => void;
  editing: boolean;
}) {
  const { t } = useTranslation();
  const { chats, trip } = useSession();
  const [notes, setNotes] = useState<Note[]>();
  const [failed, setFailed] = useState(false);
  const [preview, setPreview] = useState<string>();
  const [compact, setCompact] = useState(
    () => matchMedia("(max-width: 899px)").matches,
  );
  const drawer = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const media = matchMedia("(max-width: 899px)");
    const update = () => setCompact(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (compact) drawer.current?.showModal();
  }, [compact]);
  useEffect(() => {
    if (editing) return;
    let live = true;
    void listNotes().then(
      (rows) => {
        if (live) {
          setNotes(rows);
          setFailed(false);
        }
      },
      () => {
        if (live) {
          setFailed(true);
          setNotes([]);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [editing]);
  const links = turnLinks(chats, point, notes ?? [], trip);
  if (!links) return null;
  const note = links.notes.find((n) => n.id === preview);
  const { turn, original } = links;
  const body = (
    <>
      <div className="panel-heading">
        {note && (
          <button aria-label={t("back")} onClick={() => setPreview(undefined)}>
            <ChevronLeft />
          </button>
        )}
        <strong className="truncate">
          {note ? title(note.text) : t("turnContext")}
        </strong>
        <button aria-label={t("close")} onClick={close}>
          <X />
        </button>
      </div>
      <div className="panel-scroll" key={note?.id ?? "turn"}>
        {note ? (
          <>
            <Markdown text={note.text} />
            <button onClick={() => edit(note)}>{t("editNote")}</button>
          </>
        ) : (
          <>
            <blockquote>{turn.question}</blockquote>
            <h3>{t("memory")}</h3>
            {links.trip ? (
              <button onClick={inspect}>
                <Map />
                <span>
                  {t("tripEvent")}
                  <small>
                    {links.trip.start} – {links.trip.end}
                  </small>
                  {links.trip.routeOpen && <small>{t("openRoute")}</small>}
                </span>
              </button>
            ) : (
              <small>{t("noLinkedTrip")}</small>
            )}
            <h3>{t("turnSources")}</h3>
            {turn.source ? (
              original ? (
                <button onClick={() => jump(turn.source!)}>
                  <span>
                    {t("source")}
                    <small>{original.question}</small>
                  </span>
                </button>
              ) : (
                <small>{t("deletedSource")}</small>
              )
            ) : (
              <small>{t("noSource")}</small>
            )}
            <h3>{t("relatedNotes")}</h3>
            {notes && !failed && (
              <small>
                {t(links.notes.length ? "noteLinksHint" : "noLinkedNotes")}
              </small>
            )}
            {failed ? (
              <p role="alert">{t("noteError")}</p>
            ) : (
              links.notes.map((n) => (
                <button key={n.id} onClick={() => setPreview(n.id)}>
                  <FileText />
                  <span>{title(n.text) || t("library")}</span>
                </button>
              ))
            )}
          </>
        )}
      </div>
    </>
  );
  return compact ? (
    <dialog
      className="turn-panel"
      aria-label={t("turnContext")}
      ref={drawer}
      onCancel={close}
    >
      {body}
    </dialog>
  ) : (
    <section className="turn-panel" aria-label={t("turnContext")}>
      {body}
    </section>
  );
}
