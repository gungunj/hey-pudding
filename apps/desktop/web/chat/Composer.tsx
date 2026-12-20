import type { Ref } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUp, EyeOff, ShieldCheck } from "lucide-react";
import { useModel } from "@agent-runtime/pi/models";
import { stop } from "@agent-runtime/pi/turn";
import type { Reference } from "@agent-runtime/context/references";
import { native } from "../shared/desktop";
import { ReferencePicker } from "./ReferencePicker";
import { useSession, type Chat } from "./session";
import { useDisk } from "./workspace";

type ComposerProps = {
  active: Chat;
  input: Ref<HTMLTextAreaElement>;
  refs?: Reference[];
  setRefs: (refs?: Reference[]) => void;
  noRecord: boolean;
  setNoRecord: (next: boolean) => void;
  resume: (id: number) => void;
  submit: () => void;
  settingsOpen: () => void;
};

export function Composer({
  active,
  input,
  refs,
  setRefs,
  noRecord,
  setNoRecord,
  resume,
  submit,
  settingsOpen,
}: ComposerProps) {
  const { t } = useTranslation();
  const edit = useSession((s) => s.edit);
  const disk = useDisk();
  const { profile, run, error } = useModel();
  const pending = run?.chatId === active.id;
  return (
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
        <button onClick={() => resume(run.chatId)}>
          {t(run.preview ? "returnToReview" : "busy")}
        </button>
      )}
      {!pending && refs && refs.length > 0 && (
        <div className="ref-chips">
          {refs.map((r) => (
            <button
              key={r.kind}
              title={t("removeRef")}
              onClick={() => setRefs(refs.filter((v) => v !== r))}
            >
              {r.kind === "memory"
                ? t(r.category)
                : r.kind === "trip"
                  ? t("tripRef")
                  : r.title}{" "}
              ×
            </button>
          ))}
        </div>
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
      {noRecord && (
        <small className="no-record-hint" role="status">
          {t("noRecordHint")}
        </small>
      )}
      <div className="flex items-center justify-between gap-2">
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
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="badge no-record-toggle"
            aria-pressed={noRecord}
            title={t("noRecordHint")}
            disabled={!!pending}
            onClick={() => setNoRecord(!noRecord)}
          >
            <EyeOff size={14} />
            <span>{t("noRecord")}</span>
          </button>
          {!run && profile.provider !== "demo" && (
            <ReferencePicker
              key={active.id}
              question={active.draft}
              value={refs}
              onChange={setRefs}
            />
          )}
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
    </div>
  );
}
