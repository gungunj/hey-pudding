import {
  lazy,
  Suspense,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  Network,
  FilePlus2,
  NotebookPen,
  Trash2,
  House,
  MessageCircle,
  Plus,
  Settings,
  ArrowUp,
  Sun,
  Lightbulb,
  Map,
  ChevronRight,
  ArrowLeft,
  ShieldCheck,
  PanelLeft,
} from "lucide-react";
import i18n, { language } from "./i18n";
import { useSession } from "./session";
import { PuddingAvatar, type PuddingState } from "./PuddingAvatar";
import { useWiki } from "./wiki";
import { TurnPanel } from "./TurnPanel";
import { MemoryDialog } from "./MemoryDialog";
import { useModel, submitModel, stop } from "./models";
import { ModelSettings, Approval } from "./ModelSettings";
import "./style.css";
import { Markdown } from "./Markdown";

import type { Citation, Note } from "./notes";
import { initialize, useDisk } from "./workspace";
import type { Source } from "../runtime/memory";

const Library = lazy(() => import("./Library"));
const Notes = lazy(async () => ({
  default: (await import("./NoteDialog")).Notes,
}));
const isPrototype =
  !isTauri() &&
  import.meta.env.DEV &&
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("prototype") === "1";

const native = isTauri();
const win = native ? getCurrentWindow() : null;
const pet = win?.label === "pet";
const open = (quick: boolean) => invoke("open_surface", { quick });

const Pose = createContext<PuddingState>("idle");
function Character({ still = false }: { still?: boolean }) {
  const state = useContext(Pose);
  return (
    <PuddingAvatar
      className="character"
      state={still ? "idle" : state}
      animate={!still}
    />
  );
}
function Pet() {
  const { t } = useTranslation();
  const origin = useRef<[number, number] | null>(null);
  return (
    <button
      aria-label={t("pet") + " · " + t(statusLabel[useContext(Pose)])}
      className="pet"
      onPointerDown={(e) => {
        if (e.button === 0) {
          origin.current = [e.clientX, e.clientY];
          e.currentTarget.setPointerCapture(e.pointerId);
        }
      }}
      onPointerMove={(e) => {
        const p = origin.current;
        if (
          p &&
          e.buttons === 1 &&
          Math.hypot(e.clientX - p[0], e.clientY - p[1]) > 4
        ) {
          origin.current = null;
          e.currentTarget.releasePointerCapture(e.pointerId);
          void win?.startDragging();
        }
      }}
      onPointerCancel={() => (origin.current = null)}
      onPointerUp={() => {
        if (origin.current) void open(true);
        origin.current = null;
      }}
      onClick={(e) => {
        if (e.detail === 0) void open(true);
      }}
    >
      <Character />
    </button>
  );
}

function Main({
  paused,
  toggle,
  onSaving,
}: {
  paused: boolean;
  toggle: () => void;
  onSaving: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const { chats, selected, select, start, edit, remove, trip } = useSession();
  const libraryControls = useRef<import("./Library").LibraryControls>(null);
  const [library, setLibrary] = useState(false);
  const [chat, setChat] = useState(false);
  const disk = useDisk();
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
  const [memory, setMemory] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const pose = useContext(Pose);
  function inspect() {
    setSidebar(false);
    setMemory(true);
  }
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState<Source>();
  function jump(source: Source) {
    setLibrary(false);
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
  const { profile, run, error } = useModel();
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
  const [quick, setQuick] = useState(false);
  const [sidebar, setSidebar] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const focus = () => requestAnimationFrame(() => input.current?.focus());
  function navigate(toChat: boolean) {
    setLibrary(false);
    setPoint(undefined);
    setChat(toChat);
    setSidebar(false);
    focus();
  }
  function home() {
    if (quick && native) {
      void open(false);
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
    void submitModel();
    navigate(true);
  }
  useEffect(() => {
    if (!win) return;
    const listener = win.listen<boolean>("surface", ({ payload }) => {
      setQuick(payload);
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
  }, [active.turns, chat, pending?.answer]);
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
        } else if (point) closePanel();
        else if (win) void win.hide();
        else setChat(false);
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSidebar(false);
        if (quick) setNotes({});
        else {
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
  }, [sidebar, start, point, library, quick]);
  const settings = (
    <button onClick={settingsOpen} title={t("settings")}>
      <Settings />
      {!quick && t("settings")}
    </button>
  );
  const composer = (
    <div className="composer">
      {disk.error && (
        <small role="alert">
          {t(disk.error)}
          {disk.retry && <button onClick={disk.retry}>{t("retry")}</button>}
        </small>
      )}
      {error?.chatId === active.id && (
        <small role="alert">{t(error.code)}</small>
      )}
      {run && !pending && (
        <button onClick={() => resume(run.chatId)}>{t("busy")}</button>
      )}
      <textarea
        readOnly={!!pending}
        ref={input}
        aria-label={t("placeholder")}
        placeholder={t("placeholder")}
        value={pending ? "" : active.draft}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={(e) => {
          if (
            e.key === "Enter" &&
            !e.shiftKey &&
            !e.nativeEvent.isComposing &&
            e.keyCode !== 229
          ) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="flex items-center justify-between">
        <button
          className="badge"
          onClick={settingsOpen}
          title={t(native ? "privacy" : "previewPrivacy")}
        >
          <ShieldCheck />
          <span className="truncate">
            {profile.provider === "demo"
              ? t("demo")
              : profile.provider + " · " + profile.model}
          </span>
        </button>
        {pending ? (
          <button onClick={stop}>{t("stop")}</button>
        ) : (
          <button
            className="send"
            disabled={!active.draft.trim() || !!run}
            onClick={submit}
            aria-label={t("send")}
          >
            <ArrowUp />
          </button>
        )}
      </div>
    </div>
  );
  const title = (c: typeof active) => c.turns[0]?.question || c.draft;
  return (
    <div
      className={"app " + (quick ? "quick " : "") + (sidebar ? "expanded" : "")}
    >
      {sidebar && <div className="scrim" onClick={() => setSidebar(false)} />}
      {!quick && (
        <aside>
          <button className="brand" onClick={home}>
            <Character />
            <span>
              Pudding
              <small role="status">
                {t(paused ? "pausedStatus" : statusLabel[pose])}
              </small>
            </span>
          </button>
          <button className={!library && !chat ? "active" : ""} onClick={home}>
            <House />
            {t("home")}
          </button>
          <button
            onClick={() => {
              setSidebar(false);
              setLibrary(true);
            }}
            className={library ? "active" : ""}
            aria-current={library ? "page" : undefined}
          >
            <NotebookPen />
            {t("library")}
          </button>
          <button onClick={inspect}>
            <Network />
            {t("memory")}
          </button>
          <button
            onClick={() => {
              settingsOpen();
              setCapabilities(true);
            }}
          >
            <ShieldCheck />
            {t("capabilities")}
          </button>
          <div className="group">
            <button
              aria-expanded={expanded}
              aria-controls="recent"
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <ChevronDown /> : <ChevronRight />}
              {t("recent")}
            </button>
            <button
              aria-label={t("newChat")}
              onClick={() => {
                start();
                navigate(true);
              }}
            >
              <Plus />
            </button>
          </div>
          <nav id="recent" aria-label={t("recent")} hidden={!expanded}>
            {recent.map((c) => (
              <button
                key={c.id}
                className={
                  !library && chat && selected === c.id ? "active" : ""
                }
                onClick={() => resume(c.id)}
              >
                <span className="truncate">{title(c)}</span>
                {run?.chatId === c.id ? (
                  <span
                    className="run-dot"
                    data-waiting={!!run.preview}
                    role="img"
                    aria-label={t(run.preview ? "awaiting" : "thinking")}
                  />
                ) : c.draft ? (
                  <small>{t("draftLabel")}</small>
                ) : (
                  c.turns.at(-1)?.created && (
                    <small>
                      {new Date(c.turns.at(-1)!.created!).toLocaleDateString(
                        i18n.language,
                        { month: "numeric", day: "numeric" },
                      )}
                    </small>
                  )
                )}
              </button>
            ))}
            {!recent.length && <small>{t("empty")}</small>}
          </nav>
          <div className="mt-auto">{settings}</div>
        </aside>
      )}
      <main>
        {library ? (
          <Suspense fallback={<small>{t("library")}</small>}>
            <Library
              ref={libraryControls}
              model={profile.provider === "ollama" ? profile.model : ""}
              menu={() => setSidebar(!sidebar)}
              notes={() => setNotes({})}
              edit={(initialNote) => setNotes({ initialNote })}
            />
          </Suspense>
        ) : (
          <>
            <header data-tauri-drag-region>
              {quick ? (
                <button title={t("home")} onClick={home}>
                  <House />
                </button>
              ) : (
                <button
                  className="drawer"
                  aria-label={t("recent")}
                  onClick={() => setSidebar(!sidebar)}
                >
                  <PanelLeft />
                </button>
              )}
              {chat && !quick && (
                <button title={t("home")} onClick={home}>
                  <ArrowLeft />
                </button>
              )}
              <strong className="truncate">
                {chat ? active.turns[0]?.question || t("chat") : t("home")}
              </strong>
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
              {quick && settings}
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
                        <div>
                          <Character />
                          {pending.answer || t("thinking")}
                        </div>
                      </article>
                    )}
                  </div>
                  {composer}
                </section>
                {point && !quick && point.chat === selected && (
                  <TurnPanel
                    key={point.chat + "-" + point.step}
                    point={point}
                    close={closePanel}
                    jump={jump}
                    inspect={inspect}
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
                  {composer}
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
                            <span className="truncate">{title(c)}</span>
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
      {memory && (
        <MemoryDialog
          close={() => setMemory(false)}
          jump={jump}
          openNote={(initialNote) => setNotes({ initialNote })}
        />
      )}
      {notes && (
        <Suspense fallback={null}>
          <Notes
            onSaving={onSaving}
            initialNote={notes.initialNote}
            source={notes.source}
            close={() => setNotes(undefined)}
            jump={jump}
          />
        </Suspense>
      )}
      <Approval />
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

const statusLabel = {
  idle: "online",
  trip: "mapMode",
  working: "thinking",
  waiting: "awaiting",
  writing: "writingNote",
  study: "online",
} as const;
function readPose(): PuddingState {
  const value = localStorage.getItem("pose");
  return value === "trip" ||
    value === "writing" ||
    value === "working" ||
    value === "waiting"
    ? value
    : "idle";
}
function App() {
  const confirmed = useSession((s) => s.trip?.confirmed);
  const [petPose, setPetPose] = useState(readPose);
  const indexing = useWiki((s) => s.pending.length > 0);
  const [saving, setSaving] = useState(false);
  const activity = useModel((s) =>
    s.run?.preview ? "waiting" : s.run ? "working" : undefined,
  );

  const [paused, setPaused] = useState(
    localStorage.getItem("paused") === "true",
  );
  useEffect(() => {
    function sync() {
      setPetPose(readPose());
      setPaused(localStorage.getItem("paused") === "true");
      void i18n.changeLanguage(language());
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  useEffect(() => {
    document.documentElement.lang = i18n.language;
    const update = (lang: string) => {
      document.documentElement.lang = lang;
    };
    i18n.on("languageChanged", update);
    return () => {
      i18n.off("languageChanged", update);
    };
  }, []);
  const pose: PuddingState = paused
    ? "idle"
    : pet
      ? petPose
      : activity === "working"
        ? "working"
        : saving || indexing
          ? "writing"
          : (activity ?? (confirmed ? "trip" : "idle"));
  useEffect(() => {
    if (native && !pet) localStorage.setItem("pose", pose);
  }, [pose]);
  return (
    <Pose.Provider value={pose}>
      <div className={paused ? "paused" : ""}>
        {pet ? (
          <Pet />
        ) : (
          <Main
            onSaving={setSaving}
            paused={paused}
            toggle={() => {
              localStorage.setItem("paused", String(!paused));
              setPaused(!paused);
            }}
          />
        )}
      </div>
    </Pose.Provider>
  );
}
async function launch() {
  if (native && !pet) {
    // An unhandled file drop must not navigate the main webview away from the app.
    const preventFileNavigation = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", preventFileNavigation);
    window.addEventListener("drop", preventFileNavigation);
  }
  if (isPrototype) {
    const { PrototypeApp } = await import("./prototype/PrototypeApp");
    createRoot(document.getElementById("root")!).render(<PrototypeApp />);
    return;
  }
  if (native && !pet) await initialize();
  createRoot(document.getElementById("root")!).render(<App />);
}
void launch();
