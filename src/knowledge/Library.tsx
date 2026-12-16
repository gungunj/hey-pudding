import { useState, useEffect, useImperativeHandle, useRef } from "react";
import { useTranslation } from "react-i18next";
import { isTauri } from "@tauri-apps/api/core";
import {
  ChevronRight,
  PanelLeft,
  NotebookPen,
  FileText,
  Undo2,
  LoaderCircle,
} from "lucide-react";
import {
  catalog,
  ImportMaterial,
  MaterialView,
  type Material,
} from "./Materials";
import { listNotes, type Note } from "../notes/notes";
import { useWiki, refreshWiki, updateWiki } from "./wiki";
import { Wiki, type WikiControls } from "./WikiPanel";
import "./library.css";

export type LibraryControls = { focusSearch(): void; escape(): boolean };
export default function Library({
  ref,
  model,
  menu,
  notes,
  edit,
}: {
  ref?: React.Ref<LibraryControls>;
  model: string;
  menu: () => void;
  notes: () => void;
  edit: (note: Note) => void;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<"wiki" | "graph">("wiki");
  const [showDocuments, setShowDocuments] = useState(false);
  const tab = showDocuments ? "documents" : view;
  function setTab(value: "wiki" | "graph" | "documents") {
    setShowDocuments(value === "documents");
    if (value !== "documents") setView(value);
  }
  const [materials, setMaterials] = useState<Material[]>([]);
  const [item, setItem] = useState<Material>();
  const [linked, setLinked] = useState<Note[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");
  const { records, pending, errors, failed, last } = useWiki();
  const wiki = useRef<WikiControls>(null);
  const documentSearch = useRef<HTMLInputElement>(null);
  const [filter, filterFiles] = useState("");
  const [undo, confirmUndo] = useState<Material>();
  const confirmation = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (undo) confirmation.current?.showModal();
  }, [undo]);
  useImperativeHandle(ref, () => ({
    focusSearch() {
      if (tab === "documents") {
        documentSearch.current?.focus();
        documentSearch.current?.select();
      } else wiki.current?.focusSearch();
    },
    escape() {
      if (tab !== "documents") return wiki.current?.escape() ?? false;
      if (filter) filterFiles("");
      else setTab(view);
      return true;
    },
  }));
  const filtered = materials.filter((file) =>
    file.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  function showSummary(id: string) {
    wiki.current?.summary(id);
  }
  function load() {
    if (!isTauri()) return;
    void refreshWiki();
    void catalog().then(
      (rows) => {
        setMaterials(rows);
        setError(false);
      },
      () => setError(true),
    );
  }
  useEffect(load, []);
  function open(file: Material) {
    setItem(file);
    setLinked([]);
  }
  useEffect(() => {
    if (!item) return;
    let active = true;
    void listNotes().then(
      (rows) => {
        if (active) setLinked(rows.filter((n) => n.materialId === item.id));
      },
      () => {
        if (active) setLinked([]);
      },
    );
    return () => {
      active = false;
    };
  }, [item]);
  const latest = records.find(
    (r) => r.source === last && materials.some((m) => m.id === last),
  );
  const current = materials.find((m) => m.id === pending[0]);
  const problem = materials.find((m) => errors[m.id]);
  const importer = (compact: boolean) => (
    <ImportMaterial
      compact={compact}
      busy={busy}
      setBusy={setBusy}
      done={(id, rows) => {
        setMaterials(rows);
        filterFiles("");
        if (model) void updateWiki(id, model);
        else setTab("documents");
      }}
    />
  );
  return (
    <div className="library">
      {undo && (
        <dialog
          aria-label={t("wikiUndo")}
          className="notes lib-confirm"
          ref={confirmation}
          onCancel={() => confirmUndo(undefined)}
        >
          <h2>{t("wikiUndo")}</h2>
          <p>{t("confirmUndo", { name: undo.name })}</p>
          <footer>
            <button onClick={() => confirmUndo(undefined)}>
              {t("cancel")}
            </button>
            <button
              onClick={() => {
                void updateWiki(undo.id, model, true);
                confirmUndo(undefined);
              }}
            >
              {t("wikiUndo")}
            </button>
          </footer>
        </dialog>
      )}
      <div className="lib-bar" data-tauri-drag-region>
        <button className="drawer" aria-label={t("recent")} onClick={menu}>
          <PanelLeft />
        </button>
        <strong>{t("library")}</strong>
        <ChevronRight />
        {(["documents", "wiki", "graph"] as const).map((key) => (
          <button
            key={key}
            aria-pressed={tab === key}
            onClick={() =>
              key === "documents"
                ? setTab(key)
                : wiki.current?.view(key === "graph")
            }
          >
            {key === "wiki" ? "Wiki" : t(key)}
          </button>
        ))}
        <button
          onClick={notes}
          className="lib-notes"
          title={t("wikiNotes")}
          aria-label={t("wikiNotes")}
        >
          <NotebookPen />
          <span>{t("wikiNotes")}</span>
        </button>
      </div>
      <div className="lib-hint">
        {pending.length ? (
          <span role="status">
            <LoaderCircle size={14} />
            {t("wikiWorking")} · {current?.name}
          </span>
        ) : failed || error ? (
          <button role="alert" onClick={load}>
            {t("wikiError")} · {t("retry")}
          </button>
        ) : problem ? (
          <span role="alert">
            {problem.name} · {t(errors[problem.id])}
            <button
              onClick={() => {
                filterFiles(problem.name);
                setTab("documents");
              }}
            >
              {t("documents")}
            </button>
          </span>
        ) : latest ? (
          <span role="status">
            {t("wikiUpdated", {
              count: new Set(latest.entries.map((e) => e.title)).size,
            })}
            <button onClick={() => showSummary(latest.source)}>
              {t("viewSummary")}
            </button>
            <button
              onClick={() =>
                confirmUndo(materials.find((m) => m.id === latest.source))
              }
            >
              <Undo2 />
              {t("wikiUndo")}
            </button>
          </span>
        ) : model ? (
          t("wikiIntro", { model })
        ) : (
          t("wikiOffline")
        )}
      </div>
      {tab === "documents" && (
        <section className="lib-documents">
          <h2>
            {t("materials")} <small>{materials.length}</small>
          </h2>
          {importer(false)}
          <input
            type="search"
            ref={documentSearch}
            className="lib-doc-search"
            value={filter}
            aria-label={t("findFile")}
            placeholder={t("findFile")}
            onChange={(e) => filterFiles(e.target.value)}
          />
          {filter && !filtered.length && <p role="status">{t("noMatches")}</p>}
          <small>{t("readOnlyHint")}</small>
          {filtered.map((file) => {
            const indexed = records.some((r) => r.source === file.id);
            const waiting = pending.includes(file.id);
            return (
              <div key={file.id} className="lib-file">
                <div>
                  <button onClick={() => open(file)}>
                    <FileText />
                    <span className="truncate">{file.name}</span>
                  </button>
                  <small>
                    {Math.ceil(file.size / 1024)} KB · {file.id.slice(0, 6)}
                  </small>
                  {indexed && (
                    <button
                      className="lib-link"
                      onClick={() => showSummary(file.id)}
                    >
                      {t("viewSummary")}
                    </button>
                  )}
                  <button
                    disabled={waiting || (!model && !indexed)}
                    onClick={() =>
                      indexed
                        ? confirmUndo(file)
                        : void updateWiki(file.id, model)
                    }
                  >
                    {t(
                      waiting
                        ? "wikiQueued"
                        : indexed
                          ? "wikiUndo"
                          : errors[file.id]
                            ? "retry"
                            : "wikiInclude",
                    )}
                  </button>
                </div>
                {errors[file.id] && (
                  <small role="alert">{t(errors[file.id])}</small>
                )}
              </div>
            );
          })}
        </section>
      )}
      <div className="lib-body" hidden={tab === "documents"}>
        <Wiki
          ref={wiki}
          importer={importer(true)}
          showGraph={() => setTab("graph")}
          materials={materials}
          graph={view === "graph"}
          query={query}
          search={setQuery}
          open={open}
          documents={() => setTab("documents")}
          read={() => setTab("wiki")}
        />
      </div>
      {item && (
        <MaterialView
          key={item.id}
          item={item}
          manage
          close={() => setItem(undefined)}
          linked={linked}
          choose={(n) => {
            setItem(undefined);
            edit(n);
          }}
          removed={() => {
            setMaterials((rows) => rows.filter((m) => m.id !== item.id));
            setItem(undefined);
            void refreshWiki();
          }}
        />
      )}
    </div>
  );
}
