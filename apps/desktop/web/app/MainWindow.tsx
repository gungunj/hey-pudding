import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import {
  Network,
  FilePlus2,
  Trash2,
  Settings,
  Map,
  ChevronRight,
  Maximize2,
  PanelLeft,
} from "lucide-react";
import { useSession } from "../chat/session";
import { Character } from "../companion/Character";
import { native, win, openSurface } from "../shared/desktop";
import { Composer } from "../chat/Composer";
import type { Reference } from "@agent-runtime/context/references";
import { TurnPanel } from "../chat/TurnPanel";
import { RetrievalGraph } from "../chat/RetrievalGraph";
import { Review } from "../memory/Review";
import { RecallStrip } from "../memory/RecallStrip";
import { spaceLabel, tripId } from "@agent-runtime/memory/memory";
import { MemoryDialog as PreviewMemory } from "../memory/MemoryDialog";
import { wikiEnabled } from "../knowledge/wikiPolicy";
import { CaptureBar, CaptureTray, MemoryNoticeBar } from "./CaptureBanner";
import { EmptyChat } from "./EmptyChat";
import {
  dismissHintKey,
  loadDismissedHints,
  pickOpenHint,
} from "../chat/openHint";
import { sentCounts } from "../chat/turnContext";
import { useMemoryNotice, syncMemory } from "@agent-runtime/memory/projection";
import { request, mutate, type TurnContextResponse } from "@agent-runtime/memory/client";
import { useModel } from "@agent-runtime/pi/models";
import { submitModel } from "@agent-runtime/pi/turn";
import { Sidebar } from "./Sidebar";
import { SettingsDialog } from "@desktop/app/settings/SettingsDialog";
import { Markdown } from "../shared/Markdown";

import type { Citation, Note } from "../notes/notes";
import { distillChat } from "../notes/distill";
import {
  capturePayload,
  readDropPayload,
  type DropPayload,
} from "../knowledge/capture";
import { cancelWiki, refreshWiki, retireWikiJobs } from "../knowledge/wiki";
import { useDisk } from "../chat/workspace";
import { useProjection } from "@agent-runtime/memory/projection";
import { removeMaterial } from "../knowledge/materialClient";
import type { Source } from "@agent-runtime/memory/memory";
import { describe, type Memory } from "@agent-runtime/memory/records";

const MemoryDialog = native ? Review : PreviewMemory;
const Library = lazy(() => import("../knowledge/Library"));
const Notes = lazy(async () => ({
  default: (await import("../notes/NoteDialog")).Notes,
}));

export function MainWindow({
  paused,
  toggle,
  onSaving,
  onCapturing,
}: {
  paused: boolean;
  toggle: () => void;
  onSaving: (busy: boolean) => void;
  onCapturing: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const { chats, selected, select, start, remove, trip, memories } =
    useSession();
  const libraryControls =
    useRef<import("../knowledge/Library").LibraryControls>(null);
  const [library, setLibrary] = useState(false);
  const disk = useDisk();
  const prefs = useProjection((s) => s.preferences);
  const space = useProjection((s) => s.current?.scope);
  const pendingCount = useProjection((s) => s.current?.pending_count ?? 0);
  const [dismissedHints, setDismissedHints] = useState(() =>
    loadDismissedHints(),
  );
  const [notes, setNotes] = useState<{
    source?: Citation;
    initialNote?: Note;
  }>();
  const [point, setPoint] = useState<Citation>();
  const trigger = useRef<HTMLButtonElement | null>(null);
  function closePanel() {
    setPoint(undefined);
    trigger.current?.focus({ preventScroll: true });
  }
  const [memory, setMemory] = useState<{ id: string; edit?: boolean }>();
  function openMemory(id: string, edit = false) {
    setLibrary(false);
    setSidebar(false);
    setMemory({ id, edit });
  }
  function inspect() {
    openMemory("trip");
  }
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState<Source>();
  function jump(source: Source) {
    setLibrary(false);
    setMemory(undefined);
    setPoint(undefined);
    select(source.chat);
    setSidebar(false);
    setTarget({ ...source });
  }
  useEffect(() => {
    const refresh = () => useSession.getState().expire();
    const timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  const active = chats.find((c) => c.id === selected)!;
  const { profile, run } = useModel();
  const memoryNotice = useMemoryNotice((s) => s.items);
  const clearMemoryNotice = useMemoryNotice((s) => s.clear);
  async function resolveInlineNotice(
    items: (typeof memoryNotice)[number][],
    action: "confirm" | "reject",
  ) {
    if (!items.length || !native) return;
    try {
      for (const item of items) {
        await mutate(action, {
          scope_id: item.scopeId,
          memory_id: item.id,
          expected_version: item.version,
        });
      }
      const remaining = useMemoryNotice
        .getState()
        .items.filter((x) => !items.some((i) => i.id === x.id));
      useMemoryNotice.getState().set(remaining);
    } catch {
      setCaptureNotice({ error: "claimProblem" });
    } finally {
      await syncMemory(true).catch(() => {});
    }
  }
  async function undoMemoryNotice(
    items: Pick<
      (typeof memoryNotice)[number],
      "id" | "scopeId" | "chat" | "step" | "version"
    >[],
  ) {
    const first = items[0];
    if (!first || !native || first.chat !== selected) return;
    try {
      const { changes } = await request<TurnContextResponse>("turn_context", {
        scope_id: first.scopeId,
        chat: first.chat,
        step: first.step,
      });
      for (const item of items) {
        const change = changes.find(
          (c) => c.id === item.id && c.version === item.version,
        );
        if (!change?.undo_seq || !change.undo_versions)
          throw Error("undoConflict");
        await mutate("undo", {
          scope_id: item.scopeId,
          target_seq: change.undo_seq,
          expected_versions: change.undo_versions,
        });
      }
      if (useMemoryNotice.getState().items === items) clearMemoryNotice();
    } catch {
      if (useSession.getState().selected === first.chat) {
        setCaptureNotice({ error: "claimProblem" });
      }
    } finally {
      void syncMemory(true).catch(() => {});
    }
  }
  const [refs, setRefs] = useState<Reference[]>();
  const [noRecordByChat, setNoRecordByChat] = useState<Record<number, boolean>>(
    {},
  );
  const noRecord = !!noRecordByChat[active.id];
  const prevTurnCounts = useRef<Record<number, number>>({});
  useEffect(() => setRefs(undefined), [selected, profile]);
  useEffect(() => {
    setPoint(undefined);
  }, [selected, space?.id]);
  useEffect(() => {
    const prev = prevTurnCounts.current[active.id];
    const next = active.turns.length;
    prevTurnCounts.current[active.id] = next;
    if (prev !== undefined && next > prev) {
      setNoRecordByChat((state) =>
        state[active.id] ? { ...state, [active.id]: false } : state,
      );
    }
  }, [active.id, active.turns.length]);
  const [trayOver, setTrayOver] = useState(false);
  const dragDepth = useRef(0);
  const [captureNotice, setCaptureNotice] = useState<{
    id?: string;
    name?: string;
    busy?: boolean;
    error?: string;
  }>();
  const wikiProfile = wikiEnabled(profile) ? profile : undefined;
  useEffect(
    () =>
      useModel.subscribe((next, previous) => {
        if (next.profile !== previous.profile) retireWikiJobs(previous.profile);
      }),
    [],
  );
  const wikiProfileRef = useRef(wikiProfile);
  wikiProfileRef.current = wikiProfile;
  async function handleCapture(payload: DropPayload) {
    if (!native) return;
    onCapturing(true);
    setCaptureNotice({ busy: true });
    try {
      const item = await capturePayload(payload, wikiProfileRef.current);
      setCaptureNotice({ id: item.id, name: item.name });
    } catch (e) {
      const error =
        typeof e === "string" &&
        ["urlInvalid", "urlFetchError", "materialInvalid"].includes(e)
          ? e
          : "materialError";
      setCaptureNotice({ error });
    } finally {
      onCapturing(false);
    }
  }
  useEffect(() => {
    if (!win) return;
    const listener = win.listen<DropPayload>("pet-drop", ({ payload }) => {
      void handleCapture(payload);
    });
    return () => {
      void listener.then((off) => off());
    };
  }, []);
  const pending = run?.chatId === active.id ? run : undefined;
  const [showSettings, setShowSettings] = useState(false);
  const [capabilities, setCapabilities] = useState(false);
  function settingsOpen() {
    setCapabilities(false);
    setSidebar(false);
    setShowSettings(true);
    dialog.current?.showModal();
  }
  const recent = chats.filter((c) => c.turns.length || c.draft);
  const [quickSurface, setQuickSurface] = useState(false);
  const [compact, setCompact] = useState(
    () => matchMedia("(max-width: 720px)").matches,
  );
  const quick = quickSurface && compact;
  const [sidebar, setSidebar] = useState(false);
  useEffect(() => {
    // Keep the native entry point separate from the current window layout.
    const media = matchMedia("(max-width: 720px)");
    const sync = () => {
      setCompact(media.matches);
      if (!media.matches) setSidebar(false);
    };
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const focus = () => requestAnimationFrame(() => input.current?.focus());
  function navigateToChat() {
    setLibrary(false);
    setMemory(undefined);
    setPoint(undefined);
    setSidebar(false);
    focus();
  }
  function resume(id: number) {
    select(id);
    navigateToChat();
  }
  function startNewChat() {
    start();
    navigateToChat();
  }
  function submit() {
    if (!active.draft.trim() || run) return;
    void submitModel(refs, { noRecord });
    setRefs(undefined);
    navigateToChat();
  }
  useEffect(() => {
    if (!win) return;
    const listener = win.listen<boolean>("surface", ({ payload }) => {
      setQuickSurface(payload);
      navigateToChat();
    });
    return () => {
      void listener.then((fn) => fn());
    };
  }, []);
  useEffect(() => {
    if (!native) return;
    void invoke("configure_menu", {
      labels: ["openMain", "chat", "hide", "restore", "quit"].map((k) => t(k)),
    });
  }, [t]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [active.turns, library, pending?.answer]);
  useEffect(() => {
    if (!target || library || memory || target.chat !== selected) return;
    const source = document.getElementById("turn-" + target.step);
    source?.scrollIntoView({ block: "center" });
    source?.focus({ preventScroll: true });
    setTarget(undefined);
  }, [target, library, memory, selected]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.isComposing || document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") {
        if (sidebar) setSidebar(false);
        else if (library) {
          e.preventDefault();
          if (!libraryControls.current?.escape()) setLibrary(false);
        } else if (memory) setMemory(undefined);
        else if (point) closePanel();
        else if (win) void win.hide();
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSidebar(false);
        if (quick) setNotes({});
        else {
          setMemory(undefined);
          setLibrary(true);
          libraryControls.current?.focusSearch();
        }
      }
      if (e.metaKey && e.key === "n") {
        e.preventDefault();
        startNewChat();
      }
      if (e.metaKey && e.key === ",") {
        e.preventDefault();
        settingsOpen();
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [sidebar, start, point, library, memory, quick]);
  const settings = (iconOnly = false) => (
    <button onClick={settingsOpen} title={t("settings")}>
      <Settings />
      {!iconOnly && t("settings")}
    </button>
  );
  const openHint =
    !pending && !active.turns.length
      ? pickOpenHint(chats, active.id, trip, memories, dismissedHints)
      : undefined;
  const composer = (
    <Composer
      active={active}
      input={input}
      refs={refs}
      setRefs={setRefs}
      noRecord={noRecord}
      setNoRecord={(value) =>
        setNoRecordByChat((state) => ({ ...state, [active.id]: value }))
      }
      resume={resume}
      submit={submit}
      settingsOpen={settingsOpen}
    />
  );
  return (
    <div
      className={"app " + (quick ? "quick " : "") + (sidebar ? "expanded" : "")}
    >
      {sidebar && <div className="scrim" onClick={() => setSidebar(false)} />}
      <Sidebar
        paused={paused}
        current={
          library
            ? "library"
            : memory
              ? "memory"
              : active.turns.length
                ? selected
                : "new"
        }
        recent={recent}
        pendingCount={pendingCount}
        inspect={inspect}
        openPending={() => openMemory("pending")}
        resume={resume}
        settings={settings()}
        showLibrary={() => {
          setSidebar(false);
          setMemory(undefined);
          setLibrary(true);
        }}
        showSearch={() => {
          setSidebar(false);
          setMemory(undefined);
          setLibrary(true);
          requestAnimationFrame(() => libraryControls.current?.focusSearch());
        }}
        newChat={startNewChat}
      />
      <main
        className={trayOver ? "main-drop-over" : undefined}
        onDragEnter={(e) => {
          if (library || memory || !native) return;
          e.preventDefault();
          dragDepth.current += 1;
          setTrayOver(true);
        }}
        onDragOver={(e) => {
          if (library || memory || !native) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={(e) => {
          if (library || memory || !native) return;
          e.preventDefault();
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setTrayOver(false);
        }}
        onDrop={(e) => {
          if (library || memory || !native) return;
          e.preventDefault();
          dragDepth.current = 0;
          setTrayOver(false);
          void readDropPayload(e.dataTransfer)
            .then((payload) => {
              if (payload) void handleCapture(payload);
            })
            .catch((err) =>
              setCaptureNotice({
                error: err === "materialInvalid" ? err : "materialError",
              }),
            );
        }}
      >
        {library ? (
          <Suspense fallback={<small>{t("library")}</small>}>
            <Library
              ref={libraryControls}
              profile={wikiProfile}
              menu={() => setSidebar(!sidebar)}
              notes={() => setNotes({})}
              edit={(initialNote) => setNotes({ initialNote })}
            />
          </Suspense>
        ) : memory ? (
          <MemoryDialog
            initial={memory.id}
            autoEdit={memory.edit}
            menu={() => setSidebar(!sidebar)}
            close={() => setMemory(undefined)}
            jump={jump}
            openNote={(initialNote) => setNotes({ initialNote })}
          />
        ) : (
          <>
            <header data-tauri-drag-region>
              <button
                className="drawer"
                title={t("sidebar")}
                aria-label={t("sidebar")}
                aria-controls="workspace-sidebar"
                aria-expanded={sidebar}
                onClick={() => setSidebar(!sidebar)}
              >
                <PanelLeft />
              </button>
              <strong className="truncate">
                {space && space.id !== "personal"
                  ? spaceLabel(space, t) + " · "
                  : ""}
                {active.turns[0]?.question || t("newChat")}
              </strong>
              {!pending && active.turns.length > 0 && (
                <button
                  aria-label={t("distillChat")}
                  title={t("distillChat")}
                  onClick={() =>
                    setNotes({
                      initialNote: distillChat(active, memories, trip, {
                        fallbackTitle: t("chat"),
                        decisions: t("decision"),
                        events: t("event"),
                        preferences: t("preference"),
                        trip: t("tripEvent"),
                        openRoute: t("openRoute"),
                        discussion: t("distillDiscussion"),
                        replyLabel: t("replyLabel"),
                        turnLabel: (n) => t("distillTurn", { count: n }),
                      }),
                    })
                  }
                >
                  <FilePlus2 />
                </button>
              )}
              {!pending && (active.turns.length > 0 || active.draft) && (
                <button
                  className="delete-chat"
                  aria-label={t("removeChat")}
                  title={t("removeChat")}
                  onClick={() => deleteDialog.current?.showModal()}
                >
                  <Trash2 />
                </button>
              )}
              {quick && native && (
                <button
                  aria-label={t("expandWindow")}
                  title={t("expandWindow")}
                  onClick={() => void openSurface(false)}
                >
                  <Maximize2 />
                </button>
              )}
              {quick && settings(true)}
            </header>
            <div className="chat-layout">
              <section className="conversation">
                <div className="log" ref={log} role="log">
                  {!pending && !active.turns.length && (
                    <EmptyChat
                      hint={openHint}
                      onContinue={(hint) => resume(hint.sourceChatId)}
                      onDismiss={(key) => setDismissedHints(dismissHintKey(key))}
                    />
                  )}
                    {active.turns.map((turn, i) => (
                      <article key={i} id={"turn-" + i} tabIndex={-1}>
                        <p>{turn.question}</p>
                        <div>
                          <Character still />
                          <div className="reply">
                            <Markdown text={turn.answer} />
                            {memories
                              .filter(
                                (m) =>
                                  m.source?.chat === active.id &&
                                  m.source!.step === i,
                              )
                              .map((m) => (
                                <div key={m.id} className="memory-notice">
                                  <button
                                    className="memory-notice-main"
                                    onClick={() => openMemory(m.id)}
                                  >
                                    <span className="memory-notice-tag">
                                      {t("savedMemory", {
                                        category: t(m.category),
                                      })}
                                    </span>
                                    <span className="truncate">
                                      {describe(m)}
                                    </span>
                                  </button>
                                  <div className="memory-notice-actions">
                                    <button
                                      className="memory-notice-act"
                                      onClick={() => openMemory(m.id, true)}
                                    >
                                      {t("changeClaim")}
                                    </button>
                                    <button
                                      className="memory-notice-act"
                                      disabled={
                                        !native || !!disk.error || !!run || m.version !== 1
                                      }
                                      onClick={() => void undoMemoryNotice([{
                                        id: m.id,
                                        chat: active.id,
                                        step: i,
                                        scopeId: active.scope ?? "personal",
                                        version: 1,
                                      }])}
                                    >
                                      {t("undoCapture")}
                                    </button>
                                  </div>
                                </div>
                              ))}
                            {!!turn.memoryIds?.length && turn.local && (
                              <RecallStrip
                                items={turn.memoryIds
                                  .map(
                                    (id) =>
                                      memories.find((item) => item.id === id) ??
                                      prefs?.find((item) => item.id === id),
                                  )
                                  .filter((m): m is Memory => !!m)}
                                chats={chats}
                                onInspect={(id) => openMemory(id)}
                                onJump={jump}
                              />
                            )}
                            {trip?.confirmed &&
                              turn.context?.tripChangeId === tripId(trip.source) && (
                                <button className="source" onClick={inspect}>
                                  <Map />
                                  {t("reviewTrip")}
                                  <ChevronRight />
                                </button>
                              )}
                            <small>
                              {turn.local
                                ? t("memory")
                                : turn.model || t("demo")}
                              {turn.noRecord && ` · ${t("notRecordedTurn")}`}
                            </small>
                            {turn.lookupFailed && (
                              <small role="status">{t("lookupFailed")}</small>
                            )}
                            {(() => {
                              const counts = sentCounts(turn);
                              if (turn.local || counts.total === 0) return null;
                              const parts: string[] = [];
                              if (counts.memories > 0)
                                parts.push(
                                  t("sentMemoriesCount", {
                                    count: counts.memories,
                                  }),
                                );
                              if (counts.trip > 0) parts.push(t("tripRef"));
                              if (counts.wiki > 0)
                                parts.push(
                                  t("sentWikiCount", { count: counts.wiki }),
                                );
                              return (
                                <small className="ref-trace">
                                  {t("attachedRefs")} · {parts.join(" · ")}
                                </small>
                              );
                            })()}
                            <div className="turn-actions">
                              {!quick && (
                                <button
                                  className="source"
                                  aria-pressed={
                                    point?.chat === selected && point.step === i
                                  }
                                  onClick={(e) => {
                                    trigger.current = e.currentTarget;
                                    setPoint(
                                      point?.step === i
                                        ? undefined
                                        : {
                                            chat: selected,
                                            step: i,
                                            created: turn.created ?? 0,
                                          },
                                    );
                                  }}
                                >
                                  <Network />
                                  {t("turnContext")}
                                </button>
                              )}
                              <button
                                className="source"
                                disabled={!!disk.error}
                                onClick={() =>
                                  setNotes({
                                    source: {
                                      chat: active.id,
                                      step: i,
                                      created: turn.created ?? 0,
                                    },
                                  })
                                }
                              >
                                <FilePlus2 />
                                {t("addNote")}
                              </button>
                              {turn.source &&
                                (chats.some(
                                  (c) => c.id === turn.source?.chat,
                                ) ? (
                                  <button
                                    className="source"
                                    onClick={() => jump(turn.source!)}
                                  >
                                    {t("source")}
                                    <ChevronRight />
                                  </button>
                                ) : (
                                  <small>{t("deletedSource")}</small>
                                ))}
                            </div>
                          </div>
                        </div>
                      </article>
                    ))}
                    {pending && (
                      <article>
                        <p>{pending.question}</p>
                        {!!pending.references.length && (
                          <small className="ref-trace">
                            {t("attachedRefs")} ·{" "}
                            {pending.references
                              .map((r) =>
                                r.kind === "memory"
                                  ? t(r.category)
                                  : r.kind === "wiki"
                                    ? r.title
                                    : t("tripRef"),
                              )
                              .join(" · ")}
                          </small>
                        )}
                        <div>
                          <Character />
                          {pending.answer || t("thinking")}
                        </div>
                      </article>
                    )}
                  </div>
                  <CaptureBar
                    notice={captureNotice}
                    onUndo={(id) => {
                      cancelWiki(id);
                      setCaptureNotice(undefined);
                      void removeMaterial(id).then(() => refreshWiki());
                    }}
                    onDismiss={() => setCaptureNotice(undefined)}
                  />
                  <MemoryNoticeBar
                    items={memoryNotice}
                    onView={(id) => {
                      clearMemoryNotice();
                      openMemory(id);
                    }}
                    onUndo={(items) => void undoMemoryNotice(items)}
                    onConfirm={(items) =>
                      void resolveInlineNotice(items, "confirm")
                    }
                    onReject={(items) =>
                      void resolveInlineNotice(items, "reject")
                    }
                    onDismiss={clearMemoryNotice}
                  />
                  {composer}
                  <CaptureTray visible={trayOver} wikiProfile={wikiProfile} />
                </section>
                {point && !quick && point.chat === selected ? (
                  <TurnPanel
                    key={`${point.chat}-${point.step}-${space?.id ?? ""}`}
                    point={point}
                    close={closePanel}
                    jump={jump}
                    inspect={inspect}
                    openMemory={(id) => openMemory(id)}
                    edit={(initialNote) => setNotes({ initialNote })}
                    editing={!!notes}
                  />
                ) : (
                  !quick && (
                    <aside className="retrieval-right-rail">
                      <RetrievalGraph
                        searching={!!pending}
                        pendingQuestion={pending?.question}
                        pendingRefs={pending?.references}
                        activeTurn={active.turns.at(-1)}
                        recentMemories={memories}
                        newItems={memoryNotice}
                        spaceName={
                          space ? spaceLabel(space, t) : t("personalSpace")
                        }
                        onSelectMemory={(id) => openMemory(id)}
                        onInspectTurn={
                          active.turns.length > 0
                            ? () => {
                                const step = active.turns.length - 1;
                                const turn = active.turns[step];
                                setPoint({
                                  chat: selected,
                                  step,
                                  created: turn.created ?? 0,
                                });
                              }
                            : undefined
                        }
                      />
                    </aside>
                  )
                )}
              </div>
          </>
        )}
      </main>
      {notes && (
        <Suspense fallback={null}>
          <Notes
            onSaving={onSaving}
            initialNote={notes.initialNote}
            source={notes.source}
            wikiProfile={wikiProfile}
            close={() => setNotes(undefined)}
            jump={jump}
          />
        </Suspense>
      )}
      <dialog ref={deleteDialog}>
        <h2>{t("removeChat")}</h2>
        <p>{t("deleteHint")}</p>
        <div className="flex justify-end gap-2">
          <button onClick={() => deleteDialog.current?.close()}>
            {t("cancel")}
          </button>
          <button
            className="primary"
            onClick={() => {
              deleteDialog.current?.close();
              remove(active.id);
              setPoint(undefined);
              focus();
            }}
          >
            {t("removeChat")}
          </button>
        </div>
      </dialog>
      <dialog
        className="settings-dialog"
        ref={dialog}
        onClose={() => setShowSettings(false)}
      >
        <SettingsDialog
          open={showSettings}
          initialTab={native && capabilities ? "models" : "general"}
          native={native}
          paused={paused}
          togglePaused={toggle}
          space={space}
          backupBlocked={!!run || !!captureNotice?.busy}
          close={() => dialog.current?.close()}
        />
      </dialog>
    </div>
  );
}
