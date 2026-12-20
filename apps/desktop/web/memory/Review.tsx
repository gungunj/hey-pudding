import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PanelLeft, Search, X } from "lucide-react";
import { scopeOf, useSession } from "../chat/session";
import { useDisk } from "../chat/workspace";
import { syncMemory, useProjection } from "@agent-runtime/memory/projection";
import { useModel } from "@agent-runtime/pi/models";
import type { Note } from "../notes/notes";
import { tripId, type Source } from "@agent-runtime/memory/memory";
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
type KindFilter = "pending" | "" | "decision" | "event" | "preference";

export function Review({ initial, autoEdit, menu, jump, openNote }: Props) {
  const { t } = useTranslation();
  const scope_id = useSession(scopeOf);
  const { current, epoch } = useProjection();
  const disabled = !!useDisk((s) => s.error) || !!useModel((s) => s.run);
  const [query, setQuery] = useState("");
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
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [editInitial, setEditInitial] = useState(!!autoEdit);

  useEffect(() => {
    setFocus(initial === "trip" || initial === "pending" ? "" : initial);
    if (initial === "pending") setKind("pending");
    setEditInitial(!!autoEdit);
  }, [initial, autoEdit]);

  const ready = current?.scope.id === scope_id;
  const id = passage ? undefined : focus || page?.hits[0]?.memory_id;
  const search = {
    scope_id,
    query,
    purpose: "review",
    target: query.trim() && !kind ? "both" : "memory",
    ...(kind === "pending"
      ? { pending_only: true }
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
    try {
      await syncMemory();
      const result = await mutate(action, {
        scope_id,
        ...fields,
      });
      setEditInitial(false);
      setFocus(
        kind === "pending" ||
          ["forget", "reject", "undo", "resolve_review"].includes(action)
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
      </header>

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
            {(["", "pending", "decision", "event", "preference"] as const).map(
              (k) => (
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
                  {k === "pending" ? (
                    <>
                      {t("reviewQueue")}{" "}
                      <span className="memory-count">
                        {page?.pending_count ?? "…"}
                      </span>
                    </>
                  ) : k ? (
                    t(k)
                  ) : (
                    t("allMemories")
                  )}
                </button>
              ),
            )}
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
                        {t("claimEvidence")} {h.evidence_count ?? h.citations.length}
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
            <MemoryDetail
              key={[
                id,
                detail.memory.version,
                detail.related?.memory.id,
                detail.related?.memory.version,
              ].join("-")}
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
