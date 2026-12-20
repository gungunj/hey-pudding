import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Detail } from "@agent-runtime/memory/client";

export function ReviewPair({
  candidate,
  related,
  resolve,
  disabled,
}: {
  candidate: Detail["memory"];
  related: NonNullable<Detail["related"]>;
  resolve: (fields: object) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const old = related.memory;
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(
    candidate.body.includes(old.body)
      ? candidate.body
      : old.body.includes(candidate.body)
        ? old.body
        : old.body + "\n" + candidate.body,
  );
  const [schedule, setSchedule] = useState("candidate");
  const date = (m: Detail["memory"]) => {
    const e = m.event;
    return (
      [e?.due_date, e?.start_date, e?.end_date, e?.zone]
        .filter(Boolean)
        .join(" ") || t("reviewUndated")
    );
  };
  const pair = { related_id: old.id, related_version: old.version };
  return (
    <section className="memory-pending-card memory-comparison">
      <strong>
        {t(
          related.reason === "duplicate" ? "reviewDuplicate" : "reviewConflict",
        )}
      </strong>
      <small>
        {t("reviewExisting")} · {t(old.kind)}{" "}
        {old.confirmation === "pending" && t("claimPending")}
      </small>
      <p>{old.body}</p>
      <small>
        {[
          ...new Set(
            related.evidence.map((e) =>
              e.kind === "agent"
                ? t("mcpFrom", { client: e.native_key })
                : e.kind === "user_action"
                  ? t("claimManual")
                  : e.native_key,
            ),
          ),
        ].join(" · ")}
      </small>
      {candidate.kind === "event" && (
        <p>
          {t("reviewExisting")} · {date(old)}
          <br />
          {t("reviewCandidate")} · {date(candidate)}
        </p>
      )}
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!disabled && body.trim())
              resolve({
                ...pair,
                choice: "merge",
                body: body.trim(),
                event_from: schedule,
              });
          }}
        >
          <label>
            {t("reviewMergeText")}
            <textarea
              required
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
          {candidate.kind === "event" && date(candidate) !== date(old) && (
            <label>
              {t("reviewDate")}
              <select
                value={schedule}
                onChange={(e) => setSchedule(e.target.value)}
              >
                <option value="candidate">
                  {t("reviewCandidate")} · {date(candidate)}
                </option>
                <option value="existing">
                  {t("reviewExisting")} · {date(old)}
                </option>
              </select>
            </label>
          )}
          <div className="memory-action-row">
            <button
              className="btn-primary"
              disabled={
                disabled ||
                !body.trim() ||
                Array.from(body.trim()).length > 1000
              }
            >
              {t("reviewSave")}
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => setEditing(false)}
            >
              {t("cancel")}
            </button>
          </div>
        </form>
      ) : (
        <>
          <small>{t("reviewSeparateHint")}</small>
          <div className="memory-action-row">
            <button
              className="btn-primary"
              disabled={disabled}
              onClick={() => setEditing(true)}
            >
              {t("reviewMerge")}
            </button>
            <button
              className="btn-ghost"
              disabled={disabled}
              onClick={() => resolve({ ...pair, choice: "separate" })}
            >
              {t("reviewSeparate")}
            </button>
            <button
              className="btn-ghost"
              disabled={disabled}
              onClick={() => resolve({ ...pair, choice: "ignore" })}
            >
              {t("reviewIgnore")}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
