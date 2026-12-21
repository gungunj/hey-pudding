import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, NotebookPen, Pencil, Trash2, Undo2 } from "lucide-react";
import { useSession } from "../chat/session";
import { formatEventDates } from "../chat/turnContext";
import { catalog, type Material } from "../knowledge/materialClient";
import { listNotes, resolveSource, title, type Note } from "../notes/notes";
import { day, type Source } from "@agent-runtime/memory/memory";
import {
  request,
  type Detail,
  type MemoryMutationAction,
  type Receipt,
} from "@agent-runtime/memory/client";
import { ReviewPair } from "./ReviewPair";
import { readEvidenceSource } from "@agent-runtime/memory/evidence";

export type SaveMemory = (
  action: MemoryMutationAction,
  fields: object,
) => Promise<Receipt | undefined>;

export function MemoryDetail({
  detail,
  scopeLabel,
  autoEdit,
  disabled,
  save,
  select,
  jump,
  openNote,
}: {
  detail: Detail;
  scopeLabel?: string;
  autoEdit: boolean;
  disabled: boolean;
  save: SaveMemory;
  select: (id: string) => void;
  jump: (source: Source) => void;
  openNote: (note: Note) => void;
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
    for (const e of evidence) {
      if (e.kind !== "material" && e.kind !== "wiki") continue;
      const key = `${e.kind}:${e.native_key}:${e.revision}:${e.locator.start}:${e.locator.end}`;
      const sourceKind = e.kind;
      void (async () => {
        try {
          const text = await readEvidenceSource(
            sourceKind,
            e.native_key,
            e.revision,
          );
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

  const act = (action: MemoryMutationAction, extra: object = {}) =>
    save(action, { ...target, ...extra });

  const currentDates = formatEventDates(m.event);

  return (
    <div className="memory-detail">
      <div className="memory-detail-meta">
        <span className="memory-badge">{t(trip ? "tripEvent" : m.kind)}</span>
        {scopeLabel && <span className="memory-badge scope">{scopeLabel}</span>}
        <span
          className={`memory-badge ${pending ? "pending" : "confirmed"}`}
        >
          {t(pending ? "claimPending" : "claimConfirmed")}
        </span>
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
      {(currentDates || m.event?.note) && (
        <div className="memory-effective-meta">
          {currentDates && (
            <small className="memory-effective-dates">
              {currentDates}
              {m.event?.zone ? ` · ${m.event.zone}` : ""}
              {m.event?.route_open ? ` · ${t("openRoute")}` : ""}
            </small>
          )}
          {m.event?.note && (
            <div className="memory-plan-note">
              <span className="memory-badge muted">{t("tripPlanNote")}</span>
              <span>{m.event.note}</span>
            </div>
          )}
        </div>
      )}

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

      {active && pending && detail.related && (
        <ReviewPair candidate={m} related={detail.related} disabled={disabled}
          resolve={(fields) => void act("resolve_review", fields)} />
      )}
      {active && pending && !detail.related && (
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
        <section className="memory-section memory-timeline">
          <h3>{t("claimHistory")}</h3>
          <ol className="memory-timeline-list">
            {history.map((h) => {
              const turnParts = h.turn_key?.split(":").map(Number);
              const turnSource =
                turnParts &&
                turnParts.length === 2 &&
                turnParts.every(Number.isFinite)
                  ? { chat: turnParts[0], step: turnParts[1] }
                  : undefined;
              const turnQuote = turnSource
                ? chats.find((c) => c.id === turnSource.chat)?.turns[
                    turnSource.step
                  ]?.question
                : undefined;
              const beforeDates = formatEventDates(h.before?.event);
              const afterDates = formatEventDates(h.after?.event);
              const beforeNote = h.before?.event?.note ?? undefined;
              const afterNote = h.after?.event?.note ?? undefined;
              const datesChanged =
                Boolean(beforeDates || afterDates) &&
                beforeDates !== afterDates;
              const noteChanged =
                Boolean(beforeNote || afterNote) && beforeNote !== afterNote;
              const bodyChanged =
                typeof h.before?.body === "string" &&
                typeof h.after?.body === "string" &&
                h.before.body !== h.after.body;
              const actionKey =
                h.action === "resolve_review" && h.choice === "replace"
                  ? "memoryAction_replace"
                  : "memoryAction_" + h.action;
              const sourceLabel = h.caller_id?.startsWith("mcp:")
                ? t("mcpFrom", { client: h.caller_id.slice(4) })
                : h.caller_id === "rule"
                  ? t("changeSource_rule")
                  : h.caller_id === "host"
                    ? t("changeSource_host")
                    : t("changeSource_desktop");
              return (
                <li className="memory-timeline-item" key={h.seq}>
                  <div className="memory-history-row">
                    <small>
                      <strong>
                        {t(actionKey, { defaultValue: h.action })}
                      </strong>{" "}
                      · {new Date(h.created_at).toLocaleString()} · {sourceLabel}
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
                  {(bodyChanged || datesChanged || noteChanged) && (
                    <div className="memory-diff">
                      {bodyChanged && (
                        <>
                          <div className="memory-diff-old">
                            <span>{t("changeFrom")}</span>
                            <p>{h.before?.body}</p>
                          </div>
                          <div className="memory-diff-new">
                            <span>{t("changeTo")}</span>
                            <p>{h.after?.body}</p>
                          </div>
                        </>
                      )}
                      {datesChanged && (
                        <div className="memory-diff-dates">
                          <span className="memory-diff-old">
                            {beforeDates || t("reviewUndated")}
                          </span>
                          <span aria-hidden="true"> → </span>
                          <span className="memory-diff-new">
                            {afterDates || t("reviewUndated")}
                          </span>
                        </div>
                      )}
                      {noteChanged && (
                        <div className="memory-diff-dates">
                          {beforeNote && (
                            <>
                              <span className="memory-diff-old">
                                {beforeNote}
                              </span>
                              <span aria-hidden="true"> → </span>
                            </>
                          )}
                          <span className="memory-diff-new">
                            {afterNote || "—"}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                  {!bodyChanged &&
                    !datesChanged &&
                    !noteChanged &&
                    (h.after?.body || afterDates) && (
                      <p className="memory-timeline-summary">
                        {h.after?.body || afterDates}
                      </p>
                    )}
                  {turnSource && (
                    <div className="memory-timeline-source">
                      {turnQuote && (
                        <span className="memory-muted">“{turnQuote}”</span>
                      )}
                      {turnQuote && (
                        <button
                          className="btn-link"
                          onClick={() => jump(turnSource)}
                        >
                          {t("jumpToChat")}
                          <ArrowUpRight size={12} />
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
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
        </section>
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
