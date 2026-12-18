import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import {
  Network,
  FilePlus2,
  Trash2,
  MessageCircle,
  Settings,
  Sun,
  Lightbulb,
  Map,
  ChevronDown,
  ChevronRight,
  ArrowLeft,
  PanelLeft,
  Inbox,
  Undo2,
  X,
} from "lucide-react";
import i18n from "../shared/i18n";
import { useSession, chatTitle } from "../chat/session";
import { Character } from "../companion/Character";
import { native, win, openSurface } from "../shared/desktop";
import { Composer } from "../chat/Composer";
import type { Reference } from "../agent/references";
import { TurnPanel } from "../chat/TurnPanel";
import { Review } from "../memory/Review";
import { spaceLabel } from "../memory/memory";
import { MemoryDialog as PreviewMemory } from "../memory/MemoryDialog";
import { automaticWiki, wikiEnabled } from "../knowledge/wikiPolicy";
import { useModel } from "../agent/models";
import { stop, submitModel } from "../agent/turn";
import { Sidebar } from "./Sidebar";
import { Approval } from "../chat/Approval";
import { McpSettings } from "./settings/McpSettings";
import { BackupSettings } from "./settings/BackupSettings";
import { ModelSettings } from "../agent/ModelSettings";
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
import { useProjection } from "../memory/projection";
import { removeMaterial } from "../knowledge/materialClient";
import type { Source } from "../memory/memory";
import { describe, type Memory } from "../memory/records";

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
  const { chats, selected, select, start, remove, trip, memories, forget } =
    useSession();
  const libraryControls =
    useRef<import("../knowledge/Library").LibraryControls>(null);
  const [library, setLibrary] = useState(false);
  const [chat, setChat] = useState(false);
  const disk = useDisk();
  const prefs = useProjection((s) => s.preferences);
  const space = useProjection((s) => s.current?.scope);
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
    setChat(true);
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
  const [refs, setRefs] = useState<Reference[]>();
  useEffect(() => setRefs(undefined), [selected, profile]);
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
  const recent = chats.filter(
    (c) =>
      (c.scope ?? "personal") === (active.scope ?? "personal") &&
      (c.turns.length || c.draft),
  );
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
  function navigate(toChat: boolean) {
    setLibrary(false);
    setMemory(undefined);
    setPoint(undefined);
    setChat(toChat);
    setSidebar(false);
    focus();
  }
  function home() {
    if (quick && native) {
      void openSurface(false);
      return;
    }
    if (active.turns.length) start();
    navigate(false);
  }
  function resume(id: number) {
    select(id);
    navigate(true);
  }
  function submit() {
    if (!active.draft.trim() || run) return;
    void submitModel(refs);
    setRefs(undefined);
    navigate(true);
  }
  useEffect(() => {
    if (!win) return;
    const listener = win.listen<boolean>("surface", ({ payload }) => {
      setQuickSurface(payload);
      const s = useSession.getState();
      if (!payload && s.chats.find((c) => c.id === s.selected)?.turns.length)
        s.start();
      navigate(payload);
    });
    return () => {
      void listener.then((fn) => fn());
    };
  }, []);
  useEffect(() => {
    if (!native) return;
    void invoke("configure_menu", {
      labels: ["home", "chat", "hide", "restore", "quit"].map((k) => t(k)),
    });
  }, [t]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [active.turns, chat, library, pending?.answer, pending?.preview]);
  useEffect(() => {
    if (!target || !chat || target.chat !== selected) return;
    const source = document.getElementById("turn-" + target.step);
    source?.scrollIntoView({ block: "center" });
    source?.focus({ preventScroll: true });
    setTarget(undefined);
  }, [target, chat, selected]);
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
        else if (chat && pending?.preview) {
          stop();
          focus();
        } else if (win) void win.hide();
        else setChat(false);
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
        start();
        navigate(true);
      }
      if (e.metaKey && e.key === ",") {
        e.preventDefault();
        settingsOpen();
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [sidebar, start, point, library, memory, quick, chat, pending?.preview]);
  const settings = (iconOnly = false) => (
    <button onClick={settingsOpen} title={t("settings")}>
      <Settings />
      {!iconOnly && t("settings")}
    </button>
  );
  const composer = pending?.preview ? (
    chat ? null : (
      <button onClick={() => resume(active.id)}>{t("returnToReview")}</button>
    )
  ) : (
    <Composer
      active={active}
      input={input}
      refs={refs}
      setRefs={setRefs}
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
          library ? "library" : memory ? "memory" : chat ? selected : "home"
        }
        recent={recent}
        home={home}
        inspect={inspect}
        resume={resume}
        settings={settings()}
        showLibrary={() => {
          setSidebar(false);
          setMemory(undefined);
          setLibrary(true);
        }}
        showCapabilities={() => {
          settingsOpen();
          setCapabilities(true);
        }}
        newChat={() => {
          start();
          navigate(true);
        }}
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
              {chat && !quick && (
                <button title={t("home")} onClick={home}>
                  <ArrowLeft />
                </button>
              )}
              <strong className="truncate">
                {space && space.id !== "personal"
                  ? spaceLabel(space, t) + " · "
                  : ""}
                {chat ? active.turns[0]?.question || t("chat") : t("home")}
              </strong>
              {chat && !pending && active.turns.length > 0 && (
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
              {chat &&
                !pending &&
                (active.turns.length > 0 || active.draft) && (
                  <button
                    className="delete-chat"
                    aria-label={t("removeChat")}
                    title={t("removeChat")}
                    onClick={() => deleteDialog.current?.showModal()}
                  >
                    <Trash2 />
                  </button>
                )}
              {quick && settings(true)}
            </header>
            {chat ? (
              <div className="chat-layout">
                <section className="conversation">
                  <div className="log" ref={log} role="log">
                    {!pending && !active.turns.length && (
                      <div className="welcome">
                        <Character />
                        {t("welcome")}
                      </div>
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
                                      disabled={!!disk.error}
                                      onClick={() => forget(m.id)}
                                    >
                                      {t("undoCapture")}
                                    </button>
                                  </div>
                                </div>
                              ))}
                            {!!turn.memoryIds?.length && (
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
                              trip.source.chat === active.id &&
                              (trip.askedAt ?? trip.source.step) + 1 === i && (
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
                            </small>
                            {turn.lookupFailed && (
                              <small role="status">{t("lookupFailed")}</small>
                            )}
                            {!!turn.references?.length && (
                              <small className="ref-trace">
                                {t("attachedRefs")} ·{" "}
                                {turn.references
                                  .map((r) =>
                                    r.kind === "trip"
                                      ? t("tripRef")
                                      : r.title +
                                        (r.version ? " v" + r.version : ""),
                                  )
                                  .join(" · ")}
                              </small>
                            )}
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
                        {pending.preview ? (
                          <div>
                            <Character />
                            <Approval
                              key={pending.id}
                              run={pending}
                              onCancel={() => {
                                stop();
                                focus();
                              }}
                            />
                          </div>
                        ) : (
                          <>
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
                          </>
                        )}
                      </article>
                    )}
                  </div>
                  {captureNotice && (
                    <div
                      className="capture-bar"
                      role={captureNotice.error ? "alert" : "status"}
                    >
                      <Inbox size={15} />
                      <span className="truncate">
                        {captureNotice.busy
                          ? t("capturingSource")
                          : captureNotice.error
                            ? t(captureNotice.error)
                            : t("capturedSource", {
                                name: captureNotice.name,
                              })}
                      </span>
                      {captureNotice.id && (
                        <button
                          onClick={() => {
                            const id = captureNotice.id!;
                            cancelWiki(id);
                            setCaptureNotice(undefined);
                            void removeMaterial(id).then(() =>
                              refreshWiki(),
                            );
                          }}
                        >
                          <Undo2 size={14} />
                          {t("undoCapture")}
                        </button>
                      )}
                      {!captureNotice.busy && (
                        <button
                          aria-label={t("close")}
                          onClick={() => setCaptureNotice(undefined)}
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>
                  )}
                  {composer}
                  {trayOver && (
                    <div className="chat-tray" aria-live="polite">
                      <Character still />
                      <div className="chat-tray-dish">
                        <Inbox size={20} />
                        <div>
                          <strong>{t("trayDrop")}</strong>
                          <small>
                            {automaticWiki(wikiProfile) &&
                            wikiProfile.provider !== "ollama"
                              ? t("wikiAutoHint", { model: wikiProfile.model })
                              : t("chatTrayHint")}
                          </small>
                        </div>
                      </div>
                    </div>
                  )}
                </section>
                {point && !quick && point.chat === selected && (
                  <TurnPanel
                    key={point.chat + "-" + point.step}
                    point={point}
                    close={closePanel}
                    jump={jump}
                    inspect={inspect}
                    openMemory={(id) => openMemory(id)}
                    edit={(initialNote) => setNotes({ initialNote })}
                    editing={!!notes}
                  />
                )}
              </div>
            ) : (
              <section className="home">
                <div className="canvas">
                  <Character />
                  <h1>{t("greeting")}</h1>
                  <p>{t("intro")}</p>
                  {trip?.confirmed && (
                    <button className="trip-summary" onClick={inspect}>
                      <Map />
                      {t("tripEvent")} · {trip.start} – {trip.end}
                      <ChevronRight />
                    </button>
                  )}
                  {captureNotice && (
                    <div
                      className="capture-bar"
                      role={captureNotice.error ? "alert" : "status"}
                    >
                      <Inbox size={15} />
                      <span className="truncate">
                        {captureNotice.busy
                          ? t("capturingSource")
                          : captureNotice.error
                            ? t(captureNotice.error)
                            : t("capturedSource", {
                                name: captureNotice.name,
                              })}
                      </span>
                      {captureNotice.id && (
                        <button
                          onClick={() => {
                            const id = captureNotice.id!;
                            cancelWiki(id);
                            setCaptureNotice(undefined);
                            void removeMaterial(id).then(() =>
                              refreshWiki(),
                            );
                          }}
                        >
                          <Undo2 size={14} />
                          {t("undoCapture")}
                        </button>
                      )}
                      {!captureNotice.busy && (
                        <button
                          aria-label={t("close")}
                          onClick={() => setCaptureNotice(undefined)}
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>
                  )}
                  {composer}
                  {trayOver && (
                    <div className="chat-tray" aria-live="polite">
                      <Character still />
                      <div className="chat-tray-dish">
                        <Inbox size={20} />
                        <div>
                          <strong>{t("trayDrop")}</strong>
                          <small>
                            {automaticWiki(wikiProfile) &&
                            wikiProfile.provider !== "ollama"
                              ? t("wikiAutoHint", { model: wikiProfile.model })
                              : t("chatTrayHint")}
                          </small>
                        </div>
                      </div>
                    </div>
                  )}
                  <div className="actions">
                    {(
                      [
                        ["today", "promptToday", Sun],
                        ["idea", "promptIdea", Lightbulb],
                        ["trip", "promptTrip", Map],
                      ] as const
                    ).map(([label, prompt, Icon]) => (
                      <button
                        key={label}
                        onClick={() => {
                          if (active.draft) start();
                          useSession.getState().edit(t(prompt));
                          navigate(true);
                        }}
                      >
                        <Icon />
                        {t(label)}
                      </button>
                    ))}
                  </div>
                  {recent.some((c) => c.turns.length > 0) && (
                    <div className="suggestions">
                      <h2>{t("next")}</h2>
                      {recent
                        .filter((c) => c.turns.length)
                        .slice(0, 2)
                        .map((c) => (
                          <button key={c.id} onClick={() => resume(c.id)}>
                            <MessageCircle />
                            <span className="truncate">{chatTitle(c)}</span>
                            <ChevronRight />
                          </button>
                        ))}
                    </div>
                  )}
                </div>
              </section>
            )}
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
              start();
              navigate(quick);
            }}
          >
            {t("removeChat")}
          </button>
        </div>
      </dialog>
      <dialog ref={dialog} onClose={() => setShowSettings(false)}>
        <h2>{t(capabilities ? "capabilities" : "settings")}</h2>
        {!native && <p>{t("previewPrivacy")}</p>}
        {!capabilities && (
          <>
            <label>
              {t("language")}
              <select
                value={i18n.language}
                onChange={(e) => {
                  localStorage.setItem("language", e.target.value);
                  void i18n.changeLanguage(e.target.value);
                }}
              >
                <option value="zh-CN">简体中文</option>
                <option value="en">English</option>
              </select>
            </label>
            <label>
              {t("pause")}
              <input type="checkbox" checked={paused} onChange={toggle} />
            </label>
            {native && showSettings && (
              <>
                <McpSettings key={space?.id} space={space} />
                <BackupSettings blocked={!!run || !!captureNotice?.busy} />
              </>
            )}
          </>
        )}
        {native ? (
          showSettings && (
            <ModelSettings close={() => dialog.current?.close()} />
          )
        ) : (
          <form method="dialog">
            <button>{t("close")}</button>
          </form>
        )}
      </dialog>
    </div>
  );
}

function RecallStrip({
  items,
  chats,
  onInspect,
  onJump,
}: {
  items: Memory[];
  chats: ReturnType<typeof useSession.getState>["chats"];
  onInspect: (id: string) => void;
  onJump: (source: Source) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  const first = items[0];
  return (
    <div className="recall-strip">
      <button
        className="recall-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span className="truncate">
          {items.length === 1
            ? t("recalledOne", {
                category: t(first.category),
                text: describe(first),
              })
            : t("recalledMany", { count: items.length })}
        </span>
      </button>
      {open && (
        <div className="recall-list">
          {items.map((m) => {
            const quote =
              m.source &&
              chats.find((c) => c.id === m.source!.chat)?.turns[m.source!.step]
                ?.question;
            return (
              <div className="recall-card" key={m.id}>
                <div className="recall-card-head">
                  <small>{t(m.category)}</small>
                  <div className="recall-card-actions">
                    <button onClick={() => onInspect(m.id)}>
                      {t("inspectMemory")}
                    </button>
                    {m.source && (
                      <button onClick={() => onJump(m.source!)}>
                        {t("jumpToChat")}
                      </button>
                    )}
                  </div>
                </div>
                <p>{describe(m)}</p>
                {quote && <small className="recall-quote">{quote}</small>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
