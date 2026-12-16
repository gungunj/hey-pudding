import { useState, useRef, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { Markdown } from "../shared/Markdown";
import type { Page, Revision } from "./wiki";

export function WikiEditor({
  page,
  revision,
  history,
  close,
  saved,
}: {
  page: Page;
  revision?: Revision;
  history: boolean;
  close: () => void;
  saved: (v: Revision) => void;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [base] = useState(revision?.version ?? 0);
  const [initial] = useState(
    () =>
      revision?.body ??
      [
        page.overview?.text,
        ...page.claims.flatMap((c) => [c.summary, c.article]),
      ]
        .filter(Boolean)
        .join("\n\n"),
  );
  const [draft, setDraft] = useState(initial);
  const [versions, setVersions] = useState<Revision[]>([]);
  const [mode, setMode] = useState<"edit" | "preview" | "history">(
    history ? "history" : "edit",
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
    if (history)
      void invoke<Revision[]>("wiki_revisions", { page: page.key }).then(
        setVersions,
        () => setError("wikiError"),
      );
  }, []);
  function dismiss() {
    if (!busy) {
      if (draft !== initial) setConfirm(true);
      else close();
    }
  }
  async function save() {
    setBusy(true);
    try {
      saved(
        await invoke<Revision>("save_wiki_revision", {
          page: page.key,
          base,
          body: draft,
        }),
      );
    } catch (e) {
      setError(e === "wikiConflict" ? e : "wikiError");
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="notes wiki-editor"
      aria-label={page.title}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          if (
            !e.nativeEvent.isComposing &&
            mode !== "history" &&
            !confirm &&
            !busy &&
            draft.trim() &&
            draft !== initial
          )
            void save();
        }
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (confirm) setConfirm(false);
        else dismiss();
      }}
    >
      <h2>{page.title}</h2>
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
          {mode === "history" ? (
            <>
              <h3>{t("revisionHistory")}</h3>
              {versions.map((v) => (
                <details key={v.version}>
                  <summary>
                    v{v.version} · {new Date(v.created * 1000).toLocaleString()}
                  </summary>
                  <Markdown text={v.body} />
                  <button
                    onClick={() => {
                      setDraft(v.body);
                      setMode("edit");
                    }}
                  >
                    {t("useVersion")}
                  </button>
                </details>
              ))}
            </>
          ) : (
            <>
              <small>{t("wikiEditHint")}</small>
              <div className="note-modes">
                <button
                  aria-pressed={mode === "edit"}
                  onClick={() => setMode("edit")}
                >
                  {t("editNote")}
                </button>
                <button
                  aria-pressed={mode === "preview"}
                  onClick={() => setMode("preview")}
                >
                  {t("previewNote")}
                </button>
              </div>
              {mode === "edit" ? (
                <textarea
                  autoFocus
                  readOnly={busy}
                  aria-label={t("noteBody")}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
              ) : (
                <Markdown text={draft} />
              )}
            </>
          )}
          {error && <p role="alert">{t(error)}</p>}
          <footer>
            <button onClick={dismiss} disabled={busy}>
              {t("close")}
            </button>
            {mode !== "history" && (
              <button
                className="primary"
                onClick={save}
                disabled={busy || !draft.trim() || draft === initial}
              >
                {t("savePage")}
              </button>
            )}
          </footer>
        </>
      )}
    </dialog>
  );
}
