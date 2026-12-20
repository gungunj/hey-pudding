import { useTranslation } from "react-i18next";
import { ChevronRight, Map, MessageCircle, X } from "lucide-react";
import { Character } from "../companion/Character";
import type { OpenHint } from "../chat/openHint";

export function EmptyChat({
  hint,
  onContinue,
  onDismiss,
}: {
  hint?: OpenHint;
  onContinue: (hint: OpenHint) => void;
  onDismiss: (key: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="empty-chat">
      <Character />
      <h1>{t("greeting")}</h1>
      <p>{t("intro")}</p>
      {hint && (
        <div className="open-hint-card" role="region" aria-label={t("openHintLabel")}>
          <div className="open-hint-body">
            {hint.kind === "trip" ? <Map size={16} /> : <MessageCircle size={16} />}
            <div className="open-hint-text">
              <strong>
                {hint.kind === "trip" ? t("openHintTrip") : hint.text}
              </strong>
              {hint.dates && <small>{hint.dates}</small>}
              {hint.kind === "trip" && hint.text && <small>{hint.text}</small>}
            </div>
          </div>
          <div className="open-hint-actions">
            <button
              type="button"
              className="open-hint-continue"
              onClick={() => onContinue(hint)}
            >
              {t("continueHint")}
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className="open-hint-dismiss"
              aria-label={t("hideHint")}
              title={t("hideHint")}
              onClick={() => onDismiss(hint.key)}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
