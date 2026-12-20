import { useTranslation } from "react-i18next";
import { ShieldCheck } from "lucide-react";
import type { Run } from "@agent-runtime/pi/models";
import { generate, stop, submitModel } from "@agent-runtime/pi/turn";

export function Approval({
  run,
  onCancel,
}: {
  run: Run;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const { preview, references } = run;
  if (!preview) return null;
  const { destination, request } = preview;
  // The final user message wraps the question and references for the model.
  // Render the same inputs individually, keeping the transport envelope private.
  const prior = request.messages.slice(0, -1);
  const count = prior.filter((m) => m.role === "user").length;
  const roles = {
    system: t("reviewSystem"),
    user: t("reviewUser"),
    assistant: t("reviewAssistant"),
  };
  const sources = references.map((r) => ({
    name:
      r.kind === "trip"
        ? t("tripRef")
        : r.kind === "memory"
          ? t(r.category)
          : r.title +
            (r.version === null ? " · " + t("generatedRef") : " v" + r.version),
    body:
      r.kind === "trip" ? r.start + " – " + r.end + " · " + r.zone : r.excerpt,
  }));
  const heading = t("review", { host: new URL(destination).host });
  return (
    <section className="approval" aria-label={heading}>
      <h3>
        <ShieldCheck size={17} />
        {heading}
      </h3>
      <p>
        {run.model} · {t("reviewScope")}
        {count > 0 && " · " + t("reviewHistory", { count })}
      </p>
      {!!sources.length && (
        <p>
          {t("reviewSources")} · {sources.map((s) => s.name).join(" · ")}
        </p>
      )}
      {run.lookupFailed && <p role="status">{t("lookupFailed")}</p>}
      <details
        onToggle={(e) => {
          if (e.currentTarget.open)
            e.currentTarget.scrollIntoView({ block: "nearest" });
        }}
      >
        <summary>{t("reviewContent")}</summary>
        <div className="approval-copy" tabIndex={0}>
          <p>{destination}</p>
          {[...prior, { role: "user" as const, content: run.question }].map(
            (m, i) => (
              <div key={i}>
                <strong>{roles[m.role]}</strong>
                <p>{m.content}</p>
              </div>
            ),
          )}
          {sources.map((s, i) => (
            <div key={i}>
              <strong>{s.name}</strong>
              <p>{s.body}</p>
            </div>
          ))}
        </div>
      </details>
      <footer>
        {!!sources.length && (
          <button
            className="strip-refs"
            onClick={() => {
              stop();
              void submitModel([], { noRecord: run.noRecord });
            }}
          >
            {t("reviewWithout")}
          </button>
        )}
        <button onClick={onCancel}>{t("cancel")}</button>
        <button className="approve-once" onClick={() => void generate(true)}>
          {t("approve")}
        </button>
      </footer>
    </section>
  );
}
