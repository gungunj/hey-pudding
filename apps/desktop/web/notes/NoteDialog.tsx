import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { MaterialView } from "../knowledge/Materials";
import { catalog, type Material } from "../knowledge/materialClient";
import { updateWiki } from "../knowledge/wiki";
import { Changes } from "../shared/Changes";

import { Markdown } from "../shared/Markdown";
import { FileText, Plus, ArrowUpRight, MessageCircle } from "lucide-react";
import {
  append,
  decode,
  encode,
  listNotes,
  noteId,
  resolveSource,
  saveNote,
  searchLibrary,
  title,
  type Citation,
  type Note,
} from "./notes";
import { scopeOf, useSession } from "../chat/session";
import { automaticWiki } from "../knowledge/wikiPolicy";
import type { Profile } from "@agent-runtime/pi/models";

export { Changes };

export function Notes({
  initialNote,
  wikiProfile,
  onSaving,
  source,
  close,
  jump,
}: {
  source?: Citation;
  initialNote?: Note;
  wikiProfile?: Profile;
  onSaving: (busy: boolean) => void;
  close: () => void;
  jump: (source: Citation) => void;
}) {
  const { t } = useTranslation();

  const scope = useSession(scopeOf);
  const chats = useSession((s) => s.chats).filter(
    (c) => (c.scope ?? "personal") === scope,
  );
  const dialog = useRef<HTMLDialogElement>(null);
  const [materials, setMaterials] = useState<Material[]>([]);
  const [item, setItem] = useState<Material>();
  const [materialFailed, setMaterialFailed] = useState(false);
  const [notes, setNotes] = useState<Note[]>();
  const [draft, setDraft] = useState<Note | undefined>(initialNote);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [wikiNotice, setWikiNotice] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [query, setQuery] = useState("");
  const linkedFile = materials.find((m) => m.id === draft?.materialId);
  const [mode, setMode] = useState<"editNote" | "previewNote" | "changesNote">(
    "editNote",
  );
  const { matches, turns } = searchLibrary(
    notes ?? [],
    source || draft ? [] : chats,
    draft ? "" : query,
  );
  const linked = source
    ? matches.filter((n) =>
        n.sources.some(
          (s) =>
            s.chat === source.chat &&
            s.step === source.step &&
            s.created === source.created,
        ),
      )
    : [];
  const turn = source && resolveSource(chats, source);
  const dirty = !!draft && draft.base !== encode(draft);
  function load() {
    setError("");

    if (isTauri())
      void catalog().then(
        (rows) => {
          setMaterials(rows);
          setMaterialFailed(false);
        },
        () => setMaterialFailed(true),
      );
    void listNotes().then(setNotes, () => setError("noteError"));
  }
  useEffect(() => {
    dialog.current?.showModal();
    load();
  }, []);
  function choose(note: Note) {
    setDraft(source && turn ? append(note, source, turn.question) : note);
  }
  function dismiss() {
    if (busy) return;
    if (dirty && !confirm) setConfirm(true);
    else close();
  }
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    onSaving(true);
    setError("");
    setWikiNotice("");
    try {
      setDraft(await saveNote(draft));
      setSaved(true);
      if (mode === "changesNote") setMode("previewNote");
    } catch (e) {
      setError(e === "noteConflict" ? "noteConflict" : "noteError");
    } finally {
      setBusy(false);
      onSaving(false);
    }
  }
  async function sendToWiki() {
    if (!draft || busy || dirty || !isTauri()) return;
    setBusy(true);
    setError("");
    setWikiNotice("");
    try {
      const bytes = new TextEncoder().encode(draft.text);
      let binary = "";
      for (let i = 0; i < bytes.length; i++)
        binary += String.fromCharCode(bytes[i]);
      const rawName = (title(draft.text) || "chat-summary")
        .replace(/[/\\:*?"<>|]/g, "-")
        .trim()
        .slice(0, 60);
      const id = await invoke<string>("import_material", {
        name: `${rawName || "chat-summary"}.md`,
        encoded: btoa(binary),
      });
      if (automaticWiki(wikiProfile)) {
        void updateWiki(id, wikiProfile);
        setWikiNotice("noteSentToWiki");
      } else {
        setWikiNotice("noteImportedToSources");
      }
    } catch {
      setError("materialError");
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="notes"
      aria-labelledby="notes-heading"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (confirm) setConfirm(false);
        else dismiss();
      }}
    >
      <h2 id="notes-heading">
        {t(source && !draft ? "addNote" : "wikiNotes")}
      </h2>
      {confirm ? (
        <>
          <p>{t("discardHint")}</p>
          <footer>
            <button onClick={() => setConfirm(false)}>
              {t("keepEditing")}
            </button>
            <button onClick={close}>{t("discard")}</button>
          </footer>
        </>
      ) : (
        <>
          <small>{t(isTauri() ? "notesLocal" : "notesPreview")}</small>
          {!draft ? (
            <>
              <input
                autoFocus
                type="search"
                aria-label={t(source ? "searchNotes" : "searchLibrary")}
                placeholder={t(source ? "searchNotes" : "searchLibrary")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {turn && <p className="excerpt">{turn.question}</p>}
              {notes && (
                <div className="note-list">
                  {turn && (
                    <button
                      onClick={() =>
                        choose({
                          id: noteId(),
                          base: null,
                          text: "",
                          sources: [],
                        })
                      }
                    >
                      <Plus />
                      {t("newNote")}
                    </button>
                  )}
                  {linked.length > 0 && <small>{t("linkedNotes")}</small>}
                  {linked.map((note) => (
                    <button key={note.id} onClick={() => choose(note)}>
                      <FileText />
                      <span className="truncate">{title(note.text)}</span>
                    </button>
                  ))}
                  {turn && matches.length > linked.length && (
                    <small>{t("appendNote")}</small>
                  )}
                  {!turn && !notes.length && !query.trim() && (
                    <p>{t("emptyNotes")}</p>
                  )}
                  {matches
                    .filter((n) => !linked.includes(n))
                    .map((note) => (
                      <button key={note.id} onClick={() => choose(note)}>
                        <FileText />
                        <span className="truncate">{title(note.text)}</span>
                      </button>
                    ))}
                </div>
              )}
              {turns.length > 0 && (
                <div className="note-list">
                  <small>{t("chatMatches")}</small>
                  {turns.map(({ source, excerpt }) => (
                    <button
                      key={source.chat + "-" + source.step}
                      onClick={() => {
                        close();
                        jump(source);
                      }}
                    >
                      <MessageCircle />
                      <span className="truncate">{excerpt}</span>
                    </button>
                  ))}
                </div>
              )}
              {notes && query.trim() && !matches.length && !turns.length && (
                <p role="status">{t("noMatches")}</p>
              )}
              {error && <button onClick={load}>{t("retry")}</button>}
            </>
          ) : (
            <>
              <div className="note-modes">
                {(["editNote", "previewNote", "changesNote"] as const).map(
                  (m) =>
                    m === "changesNote" &&
                    (!dirty || draft.base === null) ? null : (
                      <button
                        key={m}
                        disabled={busy}
                        aria-pressed={mode === m}
                        onClick={() => setMode(m)}
                      >
                        {t(m)}
                      </button>
                    ),
                )}
              </div>
              {mode === "previewNote" ? (
                <section className="preview" tabIndex={0}>
                  <Markdown text={draft.text} />
                </section>
              ) : mode === "changesNote" && dirty && draft.base !== null ? (
                <Changes
                  before={decode([draft.id, draft.base]).text}
                  after={draft.text}
                />
              ) : (
                <textarea
                  autoFocus
                  aria-label={t("noteBody")}
                  value={draft.text}
                  readOnly={busy}
                  onChange={(e) => {
                    setSaved(false);
                    setDraft({ ...draft, text: e.target.value });
                  }}
                />
              )}
              {draft.materialId &&
                (linkedFile ? (
                  <button
                    className="note-link"
                    onClick={() => setItem(linkedFile)}
                  >
                    <FileText />
                    <span className="truncate">{linkedFile.name}</span>
                  </button>
                ) : (
                  <small>{t("materialMissing")}</small>
                ))}
              {draft.sources.length > 0 && <small>{t("noteSources")}</small>}
              {draft.sources.map((s) => {
                const original = resolveSource(chats, s);
                return (
                  <div key={[s.chat, s.step, s.created].join(":")}>
                    {!original ? (
                      <small>{t("deletedSource")}</small>
                    ) : dirty ? (
                      <details>
                        <summary>{original.question}</summary>
                        <pre>{original.question}</pre>
                        <small>{t("replyLabel")}</small>
                        <pre>{original.answer}</pre>
                      </details>
                    ) : (
                      <button
                        className="note-link"
                        onClick={() => {
                          close();
                          jump(s);
                        }}
                      >
                        <ArrowUpRight />
                        <span className="truncate">{original.question}</span>
                      </button>
                    )}
                  </div>
                );
              })}
              {saved && <small role="status">{t("noteSaved")}</small>}
              {wikiNotice && <small role="status">{t(wikiNotice)}</small>}
            </>
          )}
          {materialFailed && (
            <p role="alert">
              {t("materialError")}
              <button onClick={load}>{t("retry")}</button>
            </p>
          )}
          {item && (
            <MaterialView
              key={item.id}
              item={item}
              removed={() => {
                setMaterials((rows) =>
                  rows.filter((row) => row.id !== item.id),
                );
                setItem(undefined);
              }}
              close={() => setItem(undefined)}
              linked={(notes ?? []).filter((n) => n.materialId === item.id)}
              choose={(n) => {
                setItem(undefined);
                choose(n);
              }}
              manage={false}
            />
          )}
          {error && <p role="alert">{t(error)}</p>}
          <footer>
            <button disabled={busy} onClick={dismiss}>
              {t(dirty ? "cancel" : "close")}
            </button>
            {draft && !dirty && isTauri() && (
              <button disabled={busy} onClick={() => void sendToWiki()}>
                {t(
                  !automaticWiki(wikiProfile)
                    ? "saveSource"
                    : wikiProfile.provider === "ollama"
                      ? "sendNoteToWiki"
                      : "sendCloudWiki",
                )}
              </button>
            )}
            {draft &&
              dirty &&
              (error === "noteConflict" ? (
                <button
                  className="primary"
                  onClick={() => {
                    setMode("editNote");
                    setDraft({ ...draft, id: noteId(), base: null });
                    setError("");
                  }}
                >
                  {t("asCopy")}
                </button>
              ) : (
                <button
                  className="primary"
                  disabled={busy || !draft.text.trim()}
                  onClick={save}
                >
                  {t("saveNote")}
                </button>
              ))}
          </footer>
        </>
      )}
    </dialog>
  );
}
