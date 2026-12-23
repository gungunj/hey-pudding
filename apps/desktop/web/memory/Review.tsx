import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LayoutList, Network, PanelLeft, Search, X } from "lucide-react";
import { MemoryCanvas } from "./MemoryCanvas";
import { scopeOf, useSession } from "../chat/session";
import { useDisk } from "../chat/workspace";
import {
  syncMemory,
  useMemoryNotice,
  useProjection,
} from "@agent-runtime/memory/projection";
import { useModel } from "@agent-runtime/pi/models";
import type { Note } from "../notes/notes";
import { spaceLabel, tripId, type Source } from "@agent-runtime/memory/memory";
import { formatEventDates } from "../chat/turnContext";
import { errorCode } from "@agent-runtime/ipc";
import {
  mutate,
  request,
  type Page,
  type Passage,
  type Detail,
} from "@agent-runtime/memory/client";
import { MemoryDetail, type SaveMemory } from "./MemoryDetail";
import { PassageDetail } from "./PassageDetail";

type Props = {
  initial: string;
  autoEdit?: boolean;
  menu: () => void;
  close: () => void;
  jump: (source: Source) => void;
  openNote: (note: Note) => void;
};

type Save = SaveMemory;
type KindFilter =
  | ""
  | "ongoing"
  | "pending"
  | "recent"
  | "decision"
  | "event"
  | "preference";

const FILTER_TABS: readonly KindFilter[] = [
  "",
  "decision",
  "event",
  "preference",
];

export function Review({ initial, autoEdit, menu, jump, openNote }: Props) {
  const { t } = useTranslation();
  const scope_id = useSession(scopeOf);
  const { current, epoch } = useProjection();
  const disabled = !!useDisk((s) => s.error) || !!useModel((s) => s.run);
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [viewMode, setViewMode] = useState<"graph" | "list">("graph");
  const [kind, setKind] = useState<KindFilter>(
    initial === "pending" ? "pending" : "",
  );
  const [page, setPage] = useState<Page>();
  const [selectedPassage, setSelectedPassage] = useState<Passage>();
  const passage =
    selectedPassage && page?.passages.includes(selectedPassage)
      ? selectedPassage
      : undefined;
  const [focus, setFocus] = useState(
    initial === "trip" || initial === "pending" ? "" : initial,
  );
  const [detail, setDetail] = useState<Detail>();
  const [notice, setNotice] = useState("");
  const [noticeMemoryId, setNoticeMemoryId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [editInitial, setEditInitial] = useState(!!autoEdit);

  useEffect(() => {
    setFocus(initial === "trip" || initial === "pending" ? "" : initial);
    if (initial === "pending") setKind("pending");
    setEditInitial(!!autoEdit);
  }, [initial, autoEdit]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const ready = current?.scope.id === scope_id;
  const id = passage ? undefined : focus || page?.hits[0]?.memory_id;
  const currentScopeLabel = current ? spaceLabel(current.scope, t) : "";
  const search = {
    scope_id,
    query,
    purpose: "review",
    limit: 25,
    max_bytes: 32768,
    target: query.trim() && !kind ? "both" : "memory",
    ...(kind === "pending"
      ? { filter: "pending", pending_only: true }
      : kind === "ongoing" || kind === "recent"
        ? { filter: kind }
        : kind
          ? { kinds: [kind] }
          : {}),
  };

  useEffect(() => {
    if (!ready) return;
    let live = true;
    const timer = setTimeout(
      () => {
        void request<Page>("fetch", search).then(
          (p) => {
            if (!live) return;
            setPage(p);
            setSelectedPassage(p.hits.length ? undefined : p.passages[0]);
            if (
              !reload &&
              initial === "trip" &&
              !query &&
              !kind &&
              !focus &&
              current?.trip
            ) {
              setFocus(tripId(current.trip.source));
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

  const save: Save = async (action, fields) => {
    if (disabled || busy || scopeOf(useSession.getState()) !== scope_id) return;
    setBusy(true);
    setNotice("");
    setNoticeMemoryId(undefined);
    try {
      await syncMemory();
      const result = await mutate(action, {
        scope_id,
        ...fields,
      });
      setEditInitial(false);
      if (action === "forget") {
        const forgottenId = (fields as { memory_id?: string }).memory_id;
        if (forgottenId) {
          const noticeState = useMemoryNotice.getState();
          const filtered = noticeState.items.filter((i) => i.id !== forgottenId);
          if (filtered.length !== noticeState.items.length) {
            noticeState.set(filtered);
          }
        }
      }
      const resolvedViewId =
        action === "resolve_review" && result.memory_id
          ? result.memory_id
          : undefined;
      if (resolvedViewId && kind === "pending" && page?.pending_count === 1) {
        setKind("");
        setFocus(resolvedViewId);
      } else {
        setFocus(
          kind === "pending" ||
            ["forget", "reject", "undo", "resolve_review"].includes(action)
            ? ""
            : (result.memory_id ?? focus),
        );
      }
      if (resolvedViewId && !(kind === "pending" && page?.pending_count === 1)) {
        setNoticeMemoryId(resolvedViewId);
      }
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
      const code = errorCode(e);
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

  const acceptAllPending = async () => {
    if (disabled || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const pendingPage = await request<Page>("fetch", {
        scope_id,
        query: "",
        purpose: "review",
        filter: "pending",
        pending_only: true,
        limit: 50,
        max_bytes: 32768,
        target: "memory",
      });
      for (const hit of pendingPage.hits) {
        try {
          await mutate("confirm", {
            scope_id,
            memory_id: hit.memory_id,
            expected_version: hit.version,
          });
        } catch {
          // Skip conflicted items so the user can inspect them individually.
        }
      }
      setKind("");
      setFocus("");
      await syncMemory(true);
      setNotice("claimSaved");
    } catch {
      setNotice("claimProblem");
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
        <div className="memory-header-controls">
          <div className="memory-search-box memory-header-search">
            <Search size={14} />
            <input
              ref={searchRef}
              type="search"
              aria-label={t(kind ? "searchMemories" : "searchMemoryText")}
              placeholder={t(kind ? "searchMemories" : "searchMemoryText")}
              value={query}
              onChange={(e) => {
                setPage(undefined);
                setQuery(e.target.value);
                setFocus("");
                setNotice("");
                setNoticeMemoryId(undefined);
              }}
            />
          </div>
          <div className="memory-tabs memory-header-tabs" role="tablist">
            {FILTER_TABS.map((k) => (
              <button
                key={k || "all"}
                role="tab"
                aria-selected={kind === k}
                onClick={() => {
                  if (k !== kind) setPage(undefined);
                  setEditInitial(false);
                  setKind(k);
                  setFocus("");
                }}
              >
                {k ? t(k) : t("allMemories")}
              </button>
            ))}
          </div>
          <div className="memory-view-switch" role="group">
            <button
              type="button"
              aria-pressed={viewMode === "graph"}
              onClick={() => setViewMode("graph")}
            >
              <Network size={13} />
              {t("memoryViewGraph")}
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "list"}
              onClick={() => setViewMode("list")}
            >
              <LayoutList size={13} />
              {t("memoryViewList")}
            </button>
          </div>
        </div>
      </header>

      {notice && (
        <div className="memory-toast" role="status">
          <span>{t(notice)}</span>
          <div className="memory-action-row">
            {noticeMemoryId && (
              <button
                className="btn-link"
                onClick={() => {
                  const targetId = noticeMemoryId;
                  setKind("");
                  setFocus(targetId);
                  setNotice("");
                  setNoticeMemoryId(undefined);
                }}
              >
                {t("viewUpdatedMemory")}
              </button>
            )}
            <button
              className="btn-icon"
              aria-label={t("close")}
              onClick={() => {
                setNotice("");
                setNoticeMemoryId(undefined);
              }}
            >
              <X />
            </button>
          </div>
        </div>
      )}

      {((page?.pending_count ?? 0) > 0 || kind === "pending") && (
        <div className="memory-incoming-banner memory-incoming-top" role="status">
          <span className="truncate">
            {t("incomingSuggestionsBanner", {
              count: page?.pending_count ?? 0,
            })}
          </span>
          <div className="memory-incoming-actions">
            {kind === "pending" ? (
              <button
                className="btn-link"
                onClick={() => {
                  setPage(undefined);
                  setKind("");
                  setFocus("");
                }}
              >
                {t("backToAllMemories")}
              </button>
            ) : (
              <>
                <button
                  className="btn-link"
                  disabled={disabled || busy}
                  onClick={() => void acceptAllPending()}
                >
                  {t("acceptAllSuggestions")}
                </button>
                <button
                  className="btn-link"
                  onClick={() => {
                    setPage(undefined);
                    setKind("pending");
                    setFocus("");
                  }}
                >
                  {t("viewSuggestions")}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      <div
        className={`memory-workspace${viewMode === "graph" ? " mode-graph" : ""}`}
      >
        {viewMode === "graph" ? (
          <div className="memory-graph-stage">
            <MemoryCanvas
              hits={page?.hits ?? []}
              spaceLabel={currentScopeLabel}
              selectedId={id}
              hasMore={!!page?.next_cursor}
              truncated={!!page?.truncated}
              onLoadMore={more}
              onSelect={(memoryId) => {
                setSelectedPassage(undefined);
                setFocus(memoryId);
                setEditInitial(false);
                setNotice("");
                setNoticeMemoryId(undefined);
              }}
            />
          </div>
        ) : (
        <aside className="memory-list-pane">
          <div
            className="memory-list"
            onKeyDown={(e) => {
              if (!page?.hits.length) return;
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              e.preventDefault();
              const idx = page.hits.findIndex((h) => h.memory_id === id);
              const nextIdx =
                e.key === "ArrowDown"
                  ? Math.min(page.hits.length - 1, idx + 1)
                  : Math.max(0, (idx === -1 ? 0 : idx) - 1);
              const next = page.hits[nextIdx];
              if (next) {
                setSelectedPassage(undefined);
                setFocus(next.memory_id);
                setEditInitial(false);
                setNotice("");
                setNoticeMemoryId(undefined);
              }
            }}
          >
            {page?.hits.map((h) => {
              const isTrip = h.semantic_key === "trip";
              const dates = formatEventDates(h.event);
              const kindClass = isTrip ? "trip" : h.kind;
              const titleText = h.title?.trim();
              const bodyText = h.excerpt?.trim();
              const showDistinctBody =
                titleText &&
                bodyText &&
                titleText.toLowerCase() !== bodyText.toLowerCase();
              return (
                <button
                  key={h.memory_id}
                  className={`memory-item memory-kind-${kindClass}`}
                  aria-pressed={id === h.memory_id}
                  onClick={() => {
                    setSelectedPassage(undefined);
                    setFocus(h.memory_id);
                    setEditInitial(false);
                    setNotice("");
                    setNoticeMemoryId(undefined);
                  }}
                >
                  <div className="memory-item-meta">
                    <span className={`memory-kind-pill ${kindClass}`}>
                      <i className="memory-kind-dot" aria-hidden="true" />
                      {t(isTrip ? "tripEvent" : h.kind)}
                    </span>
                    {dates ? (
                      <small>{dates}</small>
                    ) : (
                      h.citations.length > 0 && (
                        <small>
                          {t("claimEvidence")}{" "}
                          {h.evidence_count ?? h.citations.length}
                        </small>
                      )
                    )}
                  </div>
                  {showDistinctBody ? (
                    <>
                      <strong className="memory-item-title">{titleText}</strong>
                      <p className="memory-item-excerpt">{bodyText}</p>
                    </>
                  ) : (
                    <p className="memory-item-excerpt">
                      {bodyText || titleText}
                    </p>
                  )}
                </button>
              );
            })}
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
        )}

        <div className="memory-detail-pane">
          {passage ? (
            <PassageDetail
              key={passage.citation.source_id + ":" + passage.ordinal}
              passage={passage}
            />
          ) : detail && detail.memory.id === id ? (
            <MemoryDetail
              key={[
                id,
                detail.memory.version,
                detail.related?.memory.id,
                detail.related?.memory.version,
              ].join("-")}
              detail={detail}
              scopeLabel={currentScopeLabel}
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
