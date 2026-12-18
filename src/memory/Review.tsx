import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowUpRight,
  NotebookPen,
  PanelLeft,
  Pencil,
  Plus,
  Search,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { scopeOf, useSession } from "../chat/session";
import { useProjection, useDisk, syncMemory } from "../chat/workspace";
import { useModel } from "../agent/models";
import { catalog, type Material } from "../knowledge/Materials";
import { listNotes, resolveSource, title, type Note } from "../notes/notes";
import { day, type Source } from "./memory";
import {
  mutate,
  request,
  type Scope,
  type Page,
  type Passage,
  type Detail,
  type Receipt,
} from "./client";

type Props = {
  initial: string;
  autoEdit?: boolean;
  menu: () => void;
  close: () => void;
  jump: (source: Source) => void;
  openNote: (note: Note) => void;
};

type Save = (action: string, fields: object) => Promise<Receipt | undefined>;
type KindFilter = "" | "decision" | "event" | "preference";

export function Review({ initial, autoEdit, menu, jump, openNote }: Props) {
  const { t } = useTranslation();
  const scope_id = useSession(scopeOf);
  const { current, epoch, includePrefs } = useProjection();
  const disabled = !!useDisk((s) => s.error) || !!useModel((s) => s.run);
  const [spaces, setSpaces] = useState<Scope[]>([]);
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState("");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<KindFilter>("");
  const [page, setPage] = useState<Page>();
  const [selectedPassage, setSelectedPassage] = useState<Passage>();
  const passage =
    selectedPassage && page?.passages.includes(selectedPassage)
      ? selectedPassage
      : undefined;
  const [focus, setFocus] = useState(initial === "trip" ? "" : initial);
  const [detail, setDetail] = useState<Detail>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [editInitial, setEditInitial] = useState(!!autoEdit);

  useEffect(() => {
    setFocus(initial === "trip" ? "" : initial);
    setEditInitial(!!autoEdit);
  }, [initial, autoEdit]);

  const ready = current?.scope.id === scope_id;
  const id = passage ? undefined : focus || page?.hits[0]?.memory_id;
  const search = {
    scope_id,
    query,
    purpose: "review",
    target: query.trim() && !kind ? "both" : "memory",
    ...(kind ? { kinds: [kind] } : {}),
  };

  useEffect(() => {
    if (!ready) return;
    let live = true;
    const timer = setTimeout(
      () => {
        void Promise.all([
          request<Page>("fetch", search),
          request<{ scopes: Scope[] }>("list_scopes"),
        ]).then(
          ([p, l]) => {
            if (!live) return;
            setPage(p);
            setSelectedPassage(p.hits.length ? undefined : p.passages[0]);
            setSpaces(l.scopes);
            if (
              !reload &&
              initial === "trip" &&
              !query &&
              !kind &&
              !focus &&
              current?.trip
            ) {
              const { chat, step } = current.trip.source;
              setFocus("trip:" + chat + ":" + step);
            }
          },
          () => {
            if (live) setNotice("claimProblem");
          },
        );
      },
      query ? 150 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ready, scope_id, query, kind, epoch, reload]);

  useEffect(() => {
    if (!ready || busy) return;
    let live = true;
    if (!id) {
      setDetail(undefined);
      return;
    }
    void request<Detail>("inspect", { scope_id, memory_id: id }).then(
      (d) => {
        if (live) setDetail(d);
      },
      () => {
        if (live) {
          setFocus("");
          setDetail(undefined);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [ready, scope_id, id, epoch, reload, busy]);

  function switchTo(s: string) {
    if (disabled || s === scope_id) return;
    setFocus("");
    setDetail(undefined);
    setPage(undefined);
    setSelectedPassage(undefined);
    setEditInitial(false);
    setQuery("");
    setNotice("");
    useSession.getState().start(s);
  }

  const save: Save = async (action, fields) => {
    if (disabled || busy || scopeOf(useSession.getState()) !== scope_id) return;
    setBusy(true);
    setNotice("");
    try {
      await syncMemory();
      const result = await mutate(action, {
        ...(action === "create_scope" ? {} : { scope_id }),
        ...fields,
      });
      if (action === "create_scope" && result.scope) {
        setCreatingSpace(false);
        setNewSpaceName("");
        switchTo(result.scope.id);
        return result;
      }
      setEditInitial(false);
      setFocus(
        ["forget", "reject", "undo"].includes(action)
          ? ""
          : (result.memory_id ?? focus),
      );
      setNotice(
        result.outcome === "duplicate"
          ? "claimDuplicate"
          : result.outcome === "pending_conflict"
            ? "claimConflictKey"
            : action === "undo"
              ? "memoryAction_undo"
              : "claimSaved",
      );
      await syncMemory(true);
      return result;
    } catch (e) {
      const code = (e as { code?: string }).code;
      setNotice(
        code === "invalidState" && action === "confirm"
          ? "claimConflictKey"
          : ["versionConflict", "undoConflict", "unavailable"].includes(
                code ?? "",
              )
            ? "claimConflict"
            : "claimProblem",
      );
      if (code === "versionConflict" || code === "undoConflict")
        await syncMemory(true).catch(() => {});
    } finally {
      setBusy(false);
      setReload((v) => v + 1);
    }
  };

  const more = async () => {
    if (!page?.next_cursor) return;
    try {
      const p = await request<Page>("fetch", {
        ...search,
        cursor: page.next_cursor,
      });
      setPage((old) =>
        old === page
          ? {
              ...p,
              hits: [...page.hits, ...p.hits],
              passages: [...page.passages, ...p.passages],
            }
          : old,
      );
    } catch {
      setReload((v) => v + 1);
    }
  };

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
        {page && (
          <span className="memory-count">
            {page.hits.length + page.passages.length}
          </span>
        )}
        <div className="memory-header-actions">
          {spaces.length > 1 && (
            <select
              className="memory-space-select"
              aria-label={t("memorySpace")}
              title={t("claimScopeHint")}
              value={scope_id}
              disabled={disabled || busy}
              onChange={(e) => switchTo(e.target.value)}
            >
              {spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.id === "personal" && s.label === "Personal"
                    ? t("personalSpace")
                    : s.id === "global" && s.label === "Global"
                      ? t("globalSpace")
                      : s.label}
                </option>
              ))}
            </select>
          )}
          <button
            className="btn-icon"
            disabled={disabled || busy}
            aria-label={t("newSpace")}
            title={t("newSpace")}
            onClick={() => setCreatingSpace((v) => !v)}
          >
            <Plus size={15} />
          </button>
        </div>
      </header>

      {creatingSpace && (
        <form
          className="memory-inline-bar"
          onSubmit={(e) => {
            e.preventDefault();
            const label = newSpaceName.trim();
            if (!label) return;
            void save("create_scope", { label, visibility: "private" });
          }}
        >
          <input
            autoFocus
            required
            maxLength={100}
            aria-label={t("spaceName")}
            placeholder={t("spaceName")}
            value={newSpaceName}
            onChange={(e) => setNewSpaceName(e.target.value)}
          />
          <button className="btn-primary" disabled={disabled || busy}>
            {t("saveClaim")}
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              setCreatingSpace(false);
              setNewSpaceName("");
            }}
          >
            {t("cancel")}
          </button>
        </form>
      )}

      {scope_id !== "personal" && (
        <label className="memory-subbar">
          <input
            type="checkbox"
            checked={!!includePrefs}
            disabled={disabled || busy}
            onChange={(e) =>
              useProjection.setState({
                includePrefs: e.target.checked,
                preferences: [],
              })
            }
          />
          <span>{t("includePrefs")}</span>
        </label>
      )}

      {notice && (
        <div className="memory-toast" role="status">
          <span>{t(notice)}</span>
          <button
            className="btn-icon"
            aria-label={t("close")}
            onClick={() => setNotice("")}
          >
            <X />
          </button>
        </div>
      )}

      <div className="memory-workspace">
        <aside className="memory-list-pane">
          <div className="memory-search-box">
            <Search size={15} />
            <input
              type="search"
              aria-label={t(kind ? "searchMemories" : "searchMemoryText")}
              placeholder={t(kind ? "searchMemories" : "searchMemoryText")}
              value={query}
              onChange={(e) => {
                setPage(undefined);
                setQuery(e.target.value);
                setFocus("");
                setNotice("");
              }}
            />
          </div>
          <div className="memory-tabs" role="tablist">
            {(["", "decision", "event", "preference"] as const).map((k) => (
              <button
                key={k || "all"}
                role="tab"
                aria-selected={kind === k}
                onClick={() => {
                  if (k !== kind) setPage(undefined);
                  setKind(k);
                  setFocus("");
                }}
              >
                {k ? t(k) : t("allMemories")}
              </button>
            ))}
          </div>
          <div className="memory-list">
            {page?.hits.map((h) => (
              <button
                key={h.memory_id}
                className="memory-item"
                aria-pressed={id === h.memory_id}
                onClick={() => {
                  setSelectedPassage(undefined);
                  setFocus(h.memory_id);
                  setEditInitial(false);
                  setNotice("");
                }}
              >
                <div className="memory-item-meta">
                  <span>{t(h.kind)}</span>
                  {h.confirmation === "pending" ? (
                    <span className="memory-badge pending">
                      {t("claimPending")}
                    </span>
                  ) : (
                    h.citations.length > 0 && (
                      <small>
                        {t("claimEvidence")} {h.citations.length}
                      </small>
                    )
                  )}
                </div>
                <p>{h.excerpt || h.title}</p>
              </button>
            ))}
            {!!page?.passages.length && (
              <h3 className="memory-muted">{t("sourcePassages")}</h3>
            )}
            {page?.passages.map((p) => (
              <button
                key={p.citation.source_id + ":" + p.ordinal}
                className="memory-item"
                aria-pressed={passage === p}
                onClick={() => {
                  setSelectedPassage(p);
                  setFocus("");
                  setEditInitial(false);
                  setNotice("");
                }}
              >
                <div className="memory-item-meta">
                  <span className="truncate">{p.title}</span>
                </div>
                <p>{p.excerpt}</p>
              </button>
            ))}
            {page?.next_cursor ? (
              <button className="btn-ghost memory-more" onClick={more}>
                {t("moreClaims")}
              </button>
            ) : page?.truncated ? (
              <small className="memory-muted">{t("claimPartial")}</small>
            ) : null}
            {page && !page.hits.length && !page.passages.length && (
              <p className="memory-empty">
                {t(query || kind ? "noMatches" : "emptyMemories")}
              </p>
            )}
          </div>
        </aside>

        <div className="memory-detail-pane">
          {passage ? (
            <PassageDetail
              key={passage.citation.source_id + ":" + passage.ordinal}
              passage={passage}
            />
          ) : detail && detail.memory.id === id ? (
            <Details
              key={id + "-" + detail.memory.version}
              detail={detail}
              autoEdit={editInitial}
              disabled={disabled || busy}
              save={save}
              select={(nextId) => {
                setFocus(nextId);
                setEditInitial(false);
              }}
              jump={jump}
              openNote={openNote}
            />
          ) : (
            <div className="memory-empty-detail">
              <p>{t("emptyMemories")}</p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function Details({
  detail,
  autoEdit,
  disabled,
  save,
  select,
  jump,
  openNote,
}: {
  detail: Detail;
  autoEdit: boolean;
  disabled: boolean;
  save: Save;
  select: (id: string) => void;
  jump: Props["jump"];
  openNote: Props["openNote"];
}) {
  const { t } = useTranslation();
  const { memory: m, evidence } = detail;
  const [editing, setEditing] = useState(
    autoEdit &&
      m.status === "active" &&
      m.confirmation !== "pending" &&
      m.semantic_key !== "trip",
  );
  const [draft, setDraft] = useState(m.body);
  const [confirmForget, setConfirmForget] = useState(false);
  const [history, setHistory] = useState(detail.history);
  const [before, setBefore] = useState(detail.next_before_seq);
  const [docs, setDocs] = useState<Material[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [snippets, setSnippets] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [start, setStart] = useState(
    m.event?.start_date || m.event?.due_date || "",
  );
  const [endDate, setEndDate] = useState(m.event?.end_date ?? "");
  const chats = useSession((s) => s.chats);
  const target = { memory_id: m.id, expected_version: m.version };
  const pending = m.confirmation === "pending";
  const trip = m.semantic_key === "trip";
  const active = m.status === "active";
  const zone =
    m.event?.zone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const latestUndoable =
    active && history.find((h) => h.undoable && h.versions[m.id] === m.version);

  const turns = evidence
    .filter((e) => e.kind === "turn")
    .map((e) => {
      const [chat, step] = e.native_key.split(":").map(Number);
      return { chat, step };
    });

  useEffect(() => {
    let live = true;
    void catalog().then(
      (rows) => {
        if (live) setDocs(rows);
      },
      () => {},
    );
    void listNotes().then(
      (rows) => {
        if (!live) return;
        setNotes(
          rows.filter((n) =>
            n.sources.some((s) =>
              turns.some(
                (point) =>
                  point.chat === s.chat &&
                  point.step === s.step &&
                  resolveSource(chats, s),
              ),
            ),
          ),
        );
      },
      () => {},
    );
    // Load inline excerpts for material/wiki evidence automatically so users see context directly.
    for (const e of evidence) {
      if (e.kind !== "material" && e.kind !== "wiki") continue;
      const key = `${e.kind}:${e.native_key}:${e.revision}:${e.locator.start}:${e.locator.end}`;
      void (async () => {
        try {
          const text =
            e.kind === "wiki"
              ? (
                  await invoke<{ version: number; body: string }[]>(
                    "wiki_revisions",
                    { page: e.native_key },
                  )
                ).find((v) => String(v.version) === e.revision)?.body
              : await invoke<string>("read_material", { id: e.native_key });
          if (live && text) {
            const excerpt = Array.from(text)
              .slice(e.locator.start, e.locator.end)
              .join("");
            if (excerpt) setSnippets((prev) => ({ ...prev, [key]: excerpt }));
          }
        } catch {
          // Ignore unavailable source; card will display fallback label.
        }
      })();
    }
    return () => {
      live = false;
    };
  }, [detail]);

  const act = (action: string, extra: object = {}) =>
    save(action, { ...target, ...extra });

  return (
    <div className="memory-detail">
      <div className="memory-detail-meta">
        <span className="memory-badge">{t(trip ? "tripEvent" : m.kind)}</span>
        {m.version > 1 && <small>v{m.version}</small>}
        {!active && (
          <span className="memory-badge muted">{t("claimPast")}</span>
        )}
        {m.supersedes_id && (
          <button className="btn-link" onClick={() => select(m.supersedes_id!)}>
            {t("claimPrevious")}
          </button>
        )}
      </div>

      {editing ? (
        <form
          className="memory-edit-form"
          onSubmit={(e) => {
            e.preventDefault();
            const body = draft.trim();
            if (!body) return;
            const derivedTitle = Array.from(body).slice(0, 48).join("");
            void act("correct", { title: derivedTitle, body });
          }}
        >
          <textarea
            autoFocus
            rows={3}
            aria-label={t("claimBody")}
            required
            maxLength={240}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setDraft(m.body);
                setEditing(false);
              } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                const body = draft.trim();
                if (body && body !== m.body && !disabled) {
                  const derivedTitle = Array.from(body).slice(0, 48).join("");
                  void act("correct", { title: derivedTitle, body });
                }
              }
            }}
          />
          <div className="memory-action-row">
            <button
              className="btn-primary"
              disabled={disabled || !draft.trim() || draft.trim() === m.body}
            >
              {t("saveClaim")}
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                setDraft(m.body);
                setEditing(false);
              }}
            >
              {t("cancel")}
            </button>
          </div>
        </form>
      ) : (
        <div className="memory-body-wrap">
          {active && !pending && !trip ? (
            <button
              type="button"
              className="memory-body-editable"
              disabled={disabled}
              title={t("changeClaim")}
              onClick={() => {
                setDraft(m.body);
                setEditing(true);
              }}
            >
              <span>{m.body}</span>
              <Pencil size={13} className="memory-edit-hint" />
            </button>
          ) : (
            <p className="memory-body">{m.body}</p>
          )}
          {m.reason && <small className="memory-muted">{m.reason}</small>}
          {active && !pending && latestUndoable && (
            <div className="memory-action-row">
              <button
                className="btn-link"
                disabled={disabled}
                onClick={() =>
                  void save("undo", {
                    target_seq: latestUndoable.seq,
                    expected_versions: latestUndoable.versions,
                  })
                }
              >
                <Undo2 size={13} />
                {t("claimUndo")}
              </button>
            </div>
          )}
        </div>
      )}

      {active && pending && (
        <div className="memory-pending-card">
          <p>{t(trip ? "claimTrip" : "claimPending")}</p>
          <div className="memory-action-row">
            {!trip && (
              <button
                className="btn-primary"
                disabled={disabled}
                onClick={() => void act("confirm")}
              >
                {t("acceptClaim")}
              </button>
            )}
            <button
              className="btn-ghost"
              disabled={disabled}
              onClick={() => void act("reject")}
            >
              {t("rejectClaim")}
            </button>
          </div>
        </div>
      )}

      {active && !pending && m.kind === "event" && (
        <form
          className="memory-date-form"
          onSubmit={(e) => {
            e.preventDefault();
            const end = new FormData(e.currentTarget).get("end");
            void act("reschedule", {
              event: end
                ? { start_date: start, end_date: end, zone }
                : { due_date: start, zone },
            });
          }}
        >
          <div className="memory-date-fields">
            <label>
              <span>{t(m.event?.start_date ? "beginDate" : "eventDate")}</span>
              <input
                type="date"
                required
                min={m.event?.start_date ? undefined : day(zone)}
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
            </label>
            {m.event?.start_date && (
              <label>
                <span>{t("endDate")}</span>
                <input
                  name="end"
                  type="date"
                  required
                  min={start > day(zone) ? start : day(zone)}
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </label>
            )}
            <button
              className="btn-secondary"
              disabled={
                disabled ||
                !start ||
                (start === (m.event?.due_date ?? m.event?.start_date) &&
                  endDate === (m.event?.end_date ?? ""))
              }
            >
              {t("changeDates")}
            </button>
          </div>
          <small className="memory-muted">
            {zone}
            {m.event?.route_open ? " · " + t("openRoute") : ""}
          </small>
        </form>
      )}

      <section className="memory-section">
        <h3>
          {t("claimEvidence")} · {evidence.length}
        </h3>
        <div className="evidence-list">
          {evidence.map((e, i) => {
            if (e.kind === "agent") {
              return (
                <div className="evidence-card" key={i}>
                  <small>{t("mcpFrom", { client: e.native_key })}</small>
                  <p>{e.session_id}</p>
                </div>
              );
            }
            if (e.kind === "user_action") {
              return (
                <div className="evidence-card" key={i}>
                  <small className="memory-muted">{t("claimManual")}</small>
                </div>
              );
            }
            if (e.kind === "turn") {
              const [chat, step] = e.native_key.split(":").map(Number);
              const turn = chats.find((c) => c.id === chat)?.turns[step];
              return (
                <div className="evidence-card" key={i}>
                  <div className="evidence-card-head">
                    <small>
                      {t("source")} · {t("distillTurn", { count: step + 1 })}
                    </small>
                    {turn && (
                      <button
                        className="btn-link"
                        onClick={() => jump({ chat, step })}
                      >
                        {t("jumpToChat")}
                        <ArrowUpRight size={13} />
                      </button>
                    )}
                  </div>
                  <p className="evidence-quote">
                    {turn ? turn.question : t("deletedSource")}
                  </p>
                </div>
              );
            }
            const key = `${e.kind}:${e.native_key}:${e.revision}:${e.locator.start}:${e.locator.end}`;
            const label =
              docs.find((d) => d.id === e.native_key)?.name ?? e.native_key;
            return (
              <div className="evidence-card" key={i}>
                <div className="evidence-card-head">
                  <small>{label}</small>
                </div>
                <p className="evidence-quote">
                  {snippets[key] || t("missingRef")}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {!!notes.length && (
        <section className="memory-section">
          <h3>{t("linkedNotes")}</h3>
          <div className="memory-note-links">
            {notes.map((n) => (
              <button
                key={n.id}
                className="btn-secondary"
                onClick={() => openNote(n)}
              >
                <NotebookPen size={14} />
                {title(n.text) || t("library")}
              </button>
            ))}
          </div>
        </section>
      )}

      {error && <p role="alert">{t(error)}</p>}

      {history.length > 0 && (
        <details className="memory-history">
          <summary>{t("claimHistory")}</summary>
          {history.map((h) => (
            <div className="memory-history-row" key={h.seq}>
              <small>
                {t("memoryAction_" + h.action, { defaultValue: h.action })} ·{" "}
                {new Date(h.created_at).toLocaleString()}
              </small>
              {active && h.undoable && h.versions[m.id] === m.version && (
                <button
                  className="btn-link"
                  disabled={disabled}
                  onClick={() =>
                    void save("undo", {
                      target_seq: h.seq,
                      expected_versions: h.versions,
                    })
                  }
                >
                  {t("claimUndo")}
                </button>
              )}
            </div>
          ))}
          {before && (
            <button
              className="btn-ghost"
              onClick={() =>
                void request<Detail>("inspect", {
                  scope_id: m.scope_id,
                  memory_id: m.id,
                  before_seq: before,
                }).then(
                  (v) => {
                    setHistory([...history, ...v.history]);
                    setBefore(v.next_before_seq);
                  },
                  () => setError("claimProblem"),
                )
              }
            >
              {t("moreClaims")}
            </button>
          )}
        </details>
      )}

      {active && (
        <footer className="memory-footer">
          {confirmForget ? (
            <div className="memory-forget-confirm">
              <p>{t("forgetHint")}</p>
              <div className="memory-action-row">
                <button
                  className="btn-danger"
                  disabled={disabled}
                  onClick={() => void act("forget")}
                >
                  {t("forgetMemory")}
                </button>
                <button
                  className="btn-ghost"
                  onClick={() => setConfirmForget(false)}
                >
                  {t("cancel")}
                </button>
              </div>
            </div>
          ) : (
            <button
              className="forget"
              disabled={disabled}
              onClick={() => setConfirmForget(true)}
            >
              <Trash2 size={14} />
              {t("forgetMemory")}
            </button>
          )}
        </footer>
      )}
    </div>
  );
}

function PassageDetail({ passage: p }: { passage: Passage }) {
  const { t } = useTranslation();
  const { locator, native_key, revision } = p.citation;
  const [context, setContext] = useState<{
    before: string;
    match: string;
    after: string;
    url?: string;
  }>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [image, setImage] = useState("");
  async function open() {
    setBusy(true);
    setFailed(false);
    try {
      const text =
        p.format === "wiki"
          ? (
              await invoke<{ version: number; body: string }[]>(
                "wiki_revisions",
                { page: native_key },
              )
            ).find((v) => String(v.version) === revision)?.body
          : await invoke<string>("read_material", { id: native_key });
      if (p.format === "pdf") return;
      if (!text) throw Error();
      if (p.format === "png" || p.format === "jpeg") {
        setImage(text);
        return;
      }
      const chars = Array.from(text);
      const { start = 0, end = 0 } = locator;
      const match = chars.slice(start, end).join("");
      if (!match.startsWith(p.excerpt)) throw Error();
      setContext({
        before: chars.slice(Math.max(0, start - 300), start).join(""),
        match,
        after: chars.slice(end, end + 300).join(""),
        url: text.match(/^# .*\n\nSource URL: (https?:\/\/[^\s]+)/)?.[1],
      });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="memory-detail passage-detail">
      <small>
        {t("sourcePassages")} · {t("onlyLocal")}
      </small>
      <h3>{p.title}</h3>
      <small>
        {locator.page && t("passagePage", { page: locator.page })}
        {p.format === "wiki" && "v" + revision + " · "}
        {t("passageRange", {
          start: (locator.start ?? 0) + 1,
          end: locator.end,
        })}
      </small>
      <p>
        {context ? (
          <>
            {context.before}
            <mark>{context.match}</mark>
            {context.after}
          </>
        ) : (
          p.excerpt
        )}
      </p>
      {context?.url && <small>{context.url}</small>}
      {image && <img src={image} alt={p.title} />}
      {!context && !image && (
        <button
          className="btn-secondary"
          disabled={busy}
          onClick={() => void open()}
        >
          {t(p.format === "pdf" ? "quickLook" : "openPassage")}
        </button>
      )}
      {failed && <p role="alert">{t("materialError")}</p>}
    </article>
  );
}
