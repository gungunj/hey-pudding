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
import type { Profile } from "@agent-runtime/pi/models";
import { automaticWiki } from "./wikiPolicy";
import { cancelWiki, useWiki, refreshWiki, updateWiki } from "./wiki";
import { Wiki, type WikiControls } from "./WikiPanel";
import { VaultPanel, useVault } from "./VaultPanel";
import "./library.css";

export type LibraryControls = { focusSearch(): void; escape(): boolean };
export default function Library({
  ref,
  profile,
  menu,
  notes,
  edit,
}: {
  ref?: React.Ref<LibraryControls>;
  profile?: Profile;
  menu: () => void;
  notes: () => void;
  edit: (note: Note) => void;
}) {
  const activeModel = profile?.model?.trim() ?? "";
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
  const { revision: vaultRevision, busy: vaultBusy } = useVault();
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");
  const { records, pending, errors, failed, last } = useWiki();
  const wiki = useRef<WikiControls>(null);
  const documentSearch = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState("");
  const [visibleCount, setVisibleCount] = useState(100);
  function filterFiles(text: string) {
    setFilter(text);
    setVisibleCount(100);
  }
  const [outbound, setOutbound] = useState<Material>();
  const [undo, confirmUndo] = useState<Material>();
  const confirmation = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (undo || outbound) confirmation.current?.showModal();
  }, [undo, outbound]);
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
  const needle = filter.trim().normalize().toLowerCase();
  const filtered = materials.filter((file) =>
    file.name.normalize().toLowerCase().includes(needle),
  );
  const indexedIds = new Set(records.map((r) => r.source));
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
  useEffect(() => {
    load();
    if (vaultRevision) {
      setItem(undefined);
      confirmUndo(undefined);
      filterFiles("");
    }
  }, [vaultRevision]);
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
      busy={busy || vaultBusy}
      setBusy={setBusy}
      done={(id, rows) => {
        setMaterials(rows);
        filterFiles("");
        if (automaticWiki(profile)) void updateWiki(id, profile);
        else setTab("documents");
      }}
    />
  );
  return (
    <div className="library">
      {outbound && profile && (
        <dialog
          className="notes lib-confirm"
          ref={confirmation}
          aria-labelledby="wiki-review"
          onCancel={() => setOutbound(undefined)}
        >
          <h2 id="wiki-review">{t("wikiCloud")}</h2>
          <p>{outbound.name}</p>
          <p>
            {t("wikiConfirm", { base: profile.base, model: profile.model })}
          </p>
          <footer>
            <button onClick={() => setOutbound(undefined)}>
              {t("cancel")}
            </button>
            <button
              onClick={() => {
                void updateWiki(outbound.id, profile, "confirmed");
                setOutbound(undefined);
              }}
            >
              {t("sendCloudWiki")}
            </button>
          </footer>
        </dialog>
      )}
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
                void updateWiki(undo.id, profile, "undo");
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
            {t("wikiWorking")} · {current?.name} ({pending.length})
            {!indexedIds.has(pending[0]) && (
              <button onClick={() => cancelWiki(pending[0])}>
                {t("cancel")}
              </button>
            )}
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
        ) : activeModel && !automaticWiki(profile) ? (
          t("wikiManualHint")
        ) : activeModel ? (
          t(profile?.provider === "ollama" ? "wikiIntro" : "wikiAutoHint", {
            model: activeModel,
          })
        ) : (
          t("wikiOffline")
        )}
      </div>
      {tab === "documents" && (
        <section className="lib-documents">
          <h2>
            {t("materials")} <small>{materials.length}</small>
          </h2>
          {isTauri() && (
            <VaultPanel
              disabled={busy || !!pending.length}
              materials={materials}
              wikiCount={
                new Set(
                  records
                    .filter((r) => materials.some((m) => m.id === r.source))
                    .flatMap((r) =>
                      r.entries.map((e) =>
                        e.title.normalize("NFKC").toLowerCase().trim(),
                      ),
                    ),
                ).size
              }
            />
          )}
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
          {filtered.slice(0, visibleCount).map((file) => {
            const indexed = indexedIds.has(file.id);
            const waiting = pending.includes(file.id);
            return (
              <div key={file.id} className="lib-file">
                <div>
                  <button
                    disabled={vaultBusy}
                    title={file.name}
                    onClick={() => open(file)}
                  >
                    <FileText />
                    <span className="truncate">{file.name}</span>
                  </button>
                  <small>
                    {file.vault && "Obsidian · "}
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
                    disabled={
                      vaultBusy ||
                      (waiting && indexed) ||
                      (!waiting && !activeModel && !indexed)
                    }
                    onClick={() =>
                      waiting
                        ? cancelWiki(file.id)
                        : indexed
                          ? confirmUndo(file)
                          : profile?.provider === "ollama"
                            ? void updateWiki(file.id, profile)
                            : setOutbound(file)
                    }
                  >
                    {t(
                      waiting
                        ? indexed
                          ? "wikiQueued"
                          : "cancel"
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
          {filtered.length > visibleCount && (
            <button
              className="lib-link"
              onClick={() => setVisibleCount((n) => n + 100)}
            >
              {t("moreDocuments", { count: filtered.length - visibleCount })}
            </button>
          )}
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
