import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, FileText, Map, Undo2, X } from "lucide-react";
import { Markdown } from "../shared/Markdown";
import { MaterialView } from "../knowledge/Materials";
import { catalog, type Material } from "../knowledge/materialClient";
import { native } from "../shared/desktop";
import {
  mutate,
  request,
  type TurnContextChange,
  type TurnContextMemory,
  type TurnContextResponse,
} from "@agent-runtime/memory/client";
import { syncMemory } from "@agent-runtime/memory/projection";
import { useModel } from "@agent-runtime/pi/models";
import { scopeOf, useSession, type Turn } from "./session";
import { useDisk } from "./workspace";
import {
  formatEventDates,
  isExplicitlyCited,
  quoteForSource,
  resolvePreviewTurnContext,
} from "./turnContext";
import {
  listNotes,
  title,
  turnLinks,
  type Citation,
  type Note,
} from "../notes/notes";
import type { Source } from "@agent-runtime/memory/memory";

function WikiReferences({
  answer,
  references,
}: {
  answer: string;
  references: Extract<NonNullable<Turn["references"]>[number], { kind: "wiki" }>[];
}) {
  const { t } = useTranslation();
  const [files, setFiles] = useState<Material[]>();
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState<Material>();
  useEffect(() => {
    setFiles(undefined);
    setFailed(false);
    setOpened(undefined);
    if (!references.some((r) => r.sources?.length)) return;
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
      {references.map((r) => {
        const cited = isExplicitlyCited(answer, { kind: "wiki", title: r.title });
        return (
          <div className="turn-wiki" key={"wiki:" + r.title}>
            <div className="panel-memory-head">
              <strong>{r.title}</strong>
              {cited && <span className="panel-pill cited">{t("citedInReply")}</span>}
            </div>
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
        );
      })}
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

function MemoryStatusCard({
  item,
  answer,
  chats,
  showCited,
  openMemory,
  jump,
}: {
  item: TurnContextMemory;
  answer: string;
  chats: ReturnType<typeof useSession.getState>["chats"];
  showCited: boolean;
  openMemory: (id: string) => void;
  jump: (s: Source) => void;
}) {
  const { t } = useTranslation();
  if (item.status === "forgotten") {
    return (
      <div className="panel-memory-card muted" key={item.id}>
        <small>{t("forgottenVersion")}</small>
      </div>
    );
  }
  if (item.status === "unavailable") {
    return (
      <div className="panel-memory-card muted" key={item.id}>
        <small>
          {item.version
            ? t("versionUnavailable", { version: item.version })
            : t("versionUnavailablePlain")}
        </small>
      </div>
    );
  }
  const dates = formatEventDates(item.event);
  const cited =
    showCited &&
    isExplicitlyCited(answer, {
      kind: item.event?.start_date ? "trip" : "memory",
      title: item.title,
      body: item.body,
      dates,
    });
  const quote = quoteForSource(chats, item.source);
  return (
    <div className="panel-memory-card" key={item.id}>
      <div className="panel-memory-head">
        <div className="panel-memory-badges">
          <small>{t(item.event?.start_date ? "tripEvent" : item.kind ?? "memory")}</small>
          {item.version && (
            <span className="panel-pill">
              {item.status === "historical"
                ? t("historicalVersion", { version: item.version })
                : `v${item.version}`}
            </span>
          )}
          {item.status === "expired" && (
            <span className="panel-pill">{t("claimPast")}</span>
          )}
          {cited && <span className="panel-pill cited">{t("citedInReply")}</span>}
        </div>
        <div className="panel-memory-links">
          <button onClick={() => openMemory(item.id)}>
            {t("inspectMemory")}
          </button>
          {item.source && (
            <button onClick={() => jump(item.source!)}>
              {t("jumpToChat")}
            </button>
          )}
        </div>
      </div>
      {item.body && <p>{item.body}</p>}
      {dates && <small className="panel-dates">{dates}</small>}
      {quote && <small className="panel-memory-quote">{quote}</small>}
    </div>
  );
}

function ChangeGroup({
  label,
  items,
  chats,
  busy,
  disabled,
  openMemory,
  jump,
  onUndo,
}: {
  label: string;
  items: TurnContextChange[];
  chats: ReturnType<typeof useSession.getState>["chats"];
  busy: boolean;
  disabled: boolean;
  openMemory: (id: string, edit?: boolean) => void;
  jump: (s: Source) => void;
  onUndo: (item: TurnContextChange) => void;
}) {
  const { t } = useTranslation();
  if (!items.length) return null;
  return (
    <div className="panel-change-group">
      <h4>{label}</h4>
      {items.map((item) => {
        const dates = formatEventDates(item.event);
        const quote = quoteForSource(chats, item.source);
        return (
          <div className="panel-memory-card" key={item.id}>
            <div className="panel-memory-head">
              <div className="panel-memory-badges">
                <small>
                  {t(item.event?.start_date ? "tripEvent" : item.kind)}
                </small>
                <span className="panel-pill">v{item.version}</span>
              </div>
              <div className="panel-memory-links">
                <button onClick={() => openMemory(item.id)}>
                  {t("inspectMemory")}
                </button>
                {item.change_kind !== "pending" && !item.event?.start_date && (
                  <button onClick={() => openMemory(item.id, true)}>
                    {t("changeClaim")}
                  </button>
                )}
                {item.source && (
                  <button onClick={() => jump(item.source!)}>
                    {t("jumpToChat")}
                  </button>
                )}
                <button
                  disabled={disabled || busy}
                  onClick={() => onUndo(item)}
                  aria-label={t("undoCapture")}
                  title={t("undoCapture")}
                >
                  <Undo2 size={12} />
                </button>
              </div>
            </div>
            {item.body && <p>{item.body}</p>}
            {dates && <small className="panel-dates">{dates}</small>}
            {quote && <small className="panel-memory-quote">{quote}</small>}
          </div>
        );
      })}
    </div>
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
  openMemory: (id: string, edit?: boolean) => void;
  edit: (n: Note) => void;
  editing: boolean;
}) {
  const { t } = useTranslation();
  const { chats, trip, memories, forget } = useSession();
  const scopeId = useSession(scopeOf);
  const diskError = useDisk((s) => s.error);
  const running = useModel((s) => !!s.run);
  const [notes, setNotes] = useState<Note[]>();
  const [failed, setFailed] = useState(false);
  const [preview, setPreview] = useState<string>();
  const [contextData, setContextData] = useState<TurnContextResponse>();
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoError, setUndoError] = useState(false);
  const [reload, setReload] = useState(0);
  const [compact, setCompact] = useState(
    () =>
      typeof matchMedia === "function" &&
      matchMedia("(max-width: 899px)").matches,
  );
  const drawer = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const media = matchMedia("(max-width: 899px)");
    const update = () => setCompact(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (compact) drawer.current?.showModal();
  }, [compact]);

  // Clear previous focus synchronously whenever the turn or scope changes.
  useEffect(() => {
    setPreview(undefined);
    setContextData(undefined);
    setUndoError(false);
  }, [point.chat, point.step, scopeId]);

  useEffect(() => {
    if (editing) return;
    let live = true;
    const reqScope = scopeId;
    const reqChat = point.chat;
    void listNotes().then(
      (rows) => {
        if (
          live &&
          scopeOf(useSession.getState()) === reqScope &&
          useSession.getState().selected === reqChat
        ) {
          setNotes(rows);
          setFailed(false);
        }
      },
      () => {
        if (
          live &&
          scopeOf(useSession.getState()) === reqScope &&
          useSession.getState().selected === reqChat
        ) {
          setFailed(true);
          setNotes([]);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [editing, point.chat, point.step, scopeId]);

  const links = turnLinks(chats, point, notes ?? [], trip);
  const turn = links?.turn;

  useEffect(() => {
    if (!turn) return;
    if (!native) {
      setContextData(
        resolvePreviewTurnContext(
          turn,
          point.chat,
          point.step,
          memories,
          trip,
          scopeId,
        ),
      );
      return;
    }
    let live = true;
    const reqScope = scopeId;
    const reqChat = point.chat;
    const sentMemories = turn.local
      ? []
      : turn.context?.sent
        ? turn.context.sent
            .filter(
              (r): r is Extract<typeof r, { kind: "memory" | "trip" }> =>
                r.kind !== "wiki",
            )
            .map((r) => ({ id: r.id, scope_id: r.scopeId, version: r.version }))
        : (turn.memoryIds ?? []).map((id) => ({ id, scope_id: scopeId }));
    const localMemories = turn.local
      ? turn.context?.localBasis?.memories
        ? turn.context.localBasis.memories.map((m) => ({
            id: m.id,
            scope_id: m.scopeId,
            ...(m.version ? { version: m.version } : {}),
          }))
        : [
            ...(turn.memoryIds ?? []).map((id) => ({ id, scope_id: scopeId })),
            ...(turn.context?.localBasis?.trip
              ? [
                  {
                    id: turn.context.localBasis.trip.id,
                    scope_id: turn.context.localBasis.trip.scopeId,
                    ...(turn.context.localBasis.trip.version
                      ? { version: turn.context.localBasis.trip.version }
                      : {}),
                  },
                ]
              : []),
          ]
      : (turn.context?.localRelated ?? []).map((m) => ({
          id: m.id,
          scope_id: m.scopeId,
          ...(m.version ? { version: m.version } : {}),
        }));
    void request<TurnContextResponse>("turn_context", {
      scope_id: scopeId,
      chat: point.chat,
      step: point.step,
      sent_memories: sentMemories,
      local_memories: localMemories,
    }).then(
      (res) => {
        if (
          live &&
          scopeOf(useSession.getState()) === reqScope &&
          useSession.getState().selected === reqChat
        ) {
          setContextData(res);
        }
      },
      () => {
        if (
          live &&
          scopeOf(useSession.getState()) === reqScope &&
          useSession.getState().selected === reqChat
        ) {
          setContextData(undefined);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [point.chat, point.step, scopeId, reload, turn, memories, trip]);

  if (!links || !turn) return null;
  const note = links.notes.find((n) => n.id === preview);
  const { original } = links;
  const data =
    contextData ??
    (native
      ? undefined
      : resolvePreviewTurnContext(
          turn,
          point.chat,
          point.step,
          memories,
          trip,
          scopeId,
        ));
  const wikiRefs = turn.local
    ? []
    : (turn.references ?? []).filter(
        (r): r is Extract<typeof r, { kind: "wiki" }> => r.kind === "wiki",
      );
  const createdChanges =
    data?.changes.filter((c) => c.change_kind === "created") ?? [];
  const updatedChanges =
    data?.changes.filter((c) => c.change_kind === "updated") ?? [];
  const pendingChanges =
    data?.changes.filter((c) => c.change_kind === "pending") ?? [];

  async function handleUndo(item: TurnContextChange) {
    if (diskError || running || undoBusy) return;
    if (!native) {
      forget(item.id);
      return;
    }
    setUndoBusy(true);
    setUndoError(false);
    try {
      if (item.undo_seq && item.undo_versions) {
        await mutate("undo", {
          scope_id: item.scope_id,
          target_seq: item.undo_seq,
          expected_versions: item.undo_versions,
        });
      } else {
        await mutate("forget", {
          scope_id: item.scope_id,
          memory_id: item.id,
          expected_version: item.version,
        });
      }
      await syncMemory(true);
      setReload((n) => n + 1);
    } catch {
      setUndoError(true);
    } finally {
      setUndoBusy(false);
    }
  }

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
      <div className="panel-scroll" key={note?.id ?? `${point.chat}-${point.step}`}>
        {note ? (
          <>
            <Markdown text={note.text} />
            <button onClick={() => edit(note)}>{t("editNote")}</button>
          </>
        ) : (
          <>
            <blockquote>{turn.question}</blockquote>

            <h3>{t("sentToModel")}</h3>
            {!data ? (
              <small>{t("loadingRefs")}</small>
            ) : data.sent_memories.length === 0 && wikiRefs.length === 0 ? (
              <small>{t("nothingSentToModel")}</small>
            ) : (
              <>
                {data.sent_memories.map((item) => (
                  <MemoryStatusCard
                    key={`sent:${item.id}`}
                    item={item}
                    answer={turn.answer}
                    chats={chats}
                    showCited={true}
                    openMemory={openMemory}
                    jump={jump}
                  />
                ))}
                {wikiRefs.length > 0 && (
                  <WikiReferences
                    key={`${point.chat}-${point.step}`}
                    answer={turn.answer}
                    references={wikiRefs}
                  />
                )}
              </>
            )}

            <h3>{t("localOnly")}</h3>
            {turn.local && (
              <div className="panel-change-group">
                <h4>{t("localAnswerBasis")}</h4>
                {data?.local_memories.map((item) => (
                  <MemoryStatusCard
                    key={`local:${item.id}`}
                    item={item}
                    answer={turn.answer}
                    chats={chats}
                    showCited={false}
                    openMemory={openMemory}
                    jump={jump}
                  />
                ))}
                {turn.source &&
                  (original ? (
                    <button onClick={() => jump(turn.source!)}>
                      <span>
                        {t("source")}
                        <small>{original.question}</small>
                      </span>
                    </button>
                  ) : (
                    <small>{t("deletedSource")}</small>
                  ))}
                {!data?.local_memories.length && !turn.source && (
                  <small>{data ? t("noSource") : t("loadingRefs")}</small>
                )}
              </div>
            )}

            {!turn.local && !!data?.local_memories.length && (
              <div className="panel-change-group">
                <h4>{t("otherLocalResults")}</h4>
                <small>{t("localViewHint")}</small>
                {data.local_memories.map((item) => (
                  <MemoryStatusCard
                    key={`related:${item.id}`}
                    item={item}
                    answer={turn.answer}
                    chats={chats}
                    showCited={false}
                    openMemory={openMemory}
                    jump={jump}
                  />
                ))}
              </div>
            )}

            <div className="panel-change-group">
              <h4>{t("relatedNotes")}</h4>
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
            </div>

            {!turn.local &&
              !data?.local_memories.length &&
              links.notes.length === 0 &&
              !links.trip && <small>{t("localViewHint")}</small>}

            <h3>{t("turnMemoryChanges")}</h3>
            {undoError && <p role="alert">{t("claimProblem")}</p>}
            {turn.noRecord && <small>{t("notRecordedTurn")}</small>}
            {!data ? (
              <small>{t("loadingRefs")}</small>
            ) : !createdChanges.length &&
              !updatedChanges.length &&
              !pendingChanges.length &&
              !links.trip ? (
              <small>{t("noTurnMemoryChanges")}</small>
            ) : (
              <>
                <ChangeGroup
                  label={t("changeCreated")}
                  items={createdChanges}
                  chats={chats}
                  busy={undoBusy}
                  disabled={!!diskError || running}
                  openMemory={openMemory}
                  jump={jump}
                  onUndo={(item) => void handleUndo(item)}
                />
                <ChangeGroup
                  label={t("changeUpdated")}
                  items={updatedChanges}
                  chats={chats}
                  busy={undoBusy}
                  disabled={!!diskError || running}
                  openMemory={openMemory}
                  jump={jump}
                  onUndo={(item) => void handleUndo(item)}
                />
                <ChangeGroup
                  label={t("changePending")}
                  items={pendingChanges}
                  chats={chats}
                  busy={undoBusy}
                  disabled={!!diskError || running}
                  openMemory={openMemory}
                  jump={jump}
                  onUndo={(item) => void handleUndo(item)}
                />
                {links.trip &&
                  !data.changes.some((c) => c.event?.start_date) && (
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
                  )}
              </>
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
