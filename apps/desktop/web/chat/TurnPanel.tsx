import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, FileText, Map, X } from "lucide-react";
import { Markdown } from "../shared/Markdown";
import { MaterialView } from "../knowledge/Materials";
import { catalog, type Material } from "../knowledge/materialClient";
import { useSession, type Turn } from "./session";
import {
  listNotes,
  title,
  turnLinks,
  type Citation,
  type Note,
} from "../notes/notes";
import { describe } from "@agent-runtime/memory/records";
import type { Source } from "@agent-runtime/memory/memory";

function TurnReferences({
  references,
}: {
  references: NonNullable<Turn["references"]>;
}) {
  const { t } = useTranslation();
  const [files, setFiles] = useState<Material[]>();
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState<Material>();
  useEffect(() => {
    if (!references.some((r) => r.kind === "wiki" && r.sources?.length)) return;
    let live = true;
    void catalog().then(
      (rows) => {
        if (live) setFiles(rows);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [references]);
  return (
    <>
      {references.map((r) =>
        r.kind === "trip" ? (
          <small key="trip">{t("tripRef")}</small>
        ) : (
          <div className="turn-wiki" key={"wiki:" + r.title}>
            <strong>{r.title}</strong>
            <small>
              {r.version === null
                ? t("generatedRef")
                : t("editedRef", { version: r.version })}
            </small>
            {files &&
              r.sources?.map((id) => {
                const file = files.find((f) => f.id === id);
                return file ? (
                  <button key={id} onClick={() => setOpened(file)}>
                    <FileText />
                    <span>{file.name}</span>
                  </button>
                ) : (
                  <small key={id}>{t("missingRef")}</small>
                );
              })}
          </div>
        ),
      )}
      {failed && <p role="alert">{t("materialError")}</p>}
      {opened && (
        <MaterialView
          item={opened}
          close={() => setOpened(undefined)}
          manage={false}
          linked={[]}
          choose={() => {}}
          removed={() => {}}
        />
      )}
    </>
  );
}

export function TurnPanel({
  point,
  close,
  jump,
  inspect,
  openMemory,
  edit,
  editing,
}: {
  point: Citation;
  close: () => void;
  jump: (s: Source) => void;
  inspect: () => void;
  openMemory: (id: string) => void;
  edit: (n: Note) => void;
  editing: boolean;
}) {
  const { t } = useTranslation();
  const { chats, trip, memories } = useSession();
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
  const recorded = memories.filter(
    (m) => m.source?.chat === point.chat && m.source.step === point.step,
  );
  const cited = memories.filter((m) => turn.memoryIds?.includes(m.id));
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
            {recorded.map((m) => (
              <button key={m.id} onClick={() => openMemory(m.id)}>
                <span>
                  {t(m.category)}
                  <small>{describe(m)}</small>
                </span>
              </button>
            ))}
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
              !recorded.length &&
              !cited.length && <small>{t("noLinkedTrip")}</small>
            )}
            <h3>{t("turnSources")}</h3>
            {cited.map((m) => {
              const quote =
                m.source &&
                chats.find((c) => c.id === m.source!.chat)?.turns[m.source!.step]
                  ?.question;
              return (
                <div className="panel-memory-card" key={m.id}>
                  <div className="panel-memory-head">
                    <small>{t(m.category)}</small>
                    <div className="panel-memory-links">
                      <button onClick={() => openMemory(m.id)}>
                        {t("inspectMemory")}
                      </button>
                      {m.source && (
                        <button onClick={() => jump(m.source!)}>
                          {t("jumpToChat")}
                        </button>
                      )}
                    </div>
                  </div>
                  <p>{describe(m)}</p>
                  {quote && <small className="panel-memory-quote">{quote}</small>}
                </div>
              );
            })}
            {!!turn.references?.length && (
              <TurnReferences
                key={point.chat + "-" + point.step}
                references={turn.references}
              />
            )}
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
              !cited.length &&
              !turn.references?.length && <small>{t("noSource")}</small>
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
      onCancel={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      {body}
    </dialog>
  ) : (
    <section className="turn-panel" aria-label={t("turnContext")}>
      {body}
    </section>
  );
}
