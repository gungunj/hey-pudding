import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  loadProfile,
  presets,
  saveProfile,
  useModel,
  type Provider,
} from "./models";
import { generate, submitModel, stop } from "./turn";

export function ModelSettings({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(useModel.getState().profile);
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const remote = draft.provider !== "demo" && draft.provider !== "ollama";
  async function save(forget = false) {
    setSaving(true);
    setNotice("");
    try {
      await saveProfile(draft, key, forget);
      setKey("");
      if (forget) setNotice(t("removed"));
      else close();
    } catch (e) {
      setNotice(t(typeof e === "string" ? e : "connection"));
    } finally {
      setSaving(false);
    }
  }
  const names = {
    ollama: "Ollama",
    openai: "OpenAI",
    deepseek: "DeepSeek",
    custom: t("custom"),
    demo: t("demo"),
  };
  return (
    <fieldset disabled={saving} className="models">
      <label>
        {t("provider")}
        <select
          value={draft.provider}
          onChange={(e) => {
            setDraft(loadProfile(e.target.value as Provider));
            setKey("");
            setNotice("");
          }}
        >
          {Object.keys(presets).map((id) => (
            <option key={id} value={id}>
              {names[id as Provider]}
            </option>
          ))}
        </select>
      </label>
      {draft.provider !== "demo" && (
        <>
          <label>
            {t("model")}
            <input
              value={draft.model}
              onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              placeholder="model-id"
            />
          </label>
          {draft.provider === "custom" ? (
            <label>
              Base URL
              <input
                type="url"
                value={draft.base}
                onChange={(e) => {
                  setDraft({ ...draft, base: e.target.value });
                  setKey("");
                }}
                placeholder="https://example.com/v1"
              />
            </label>
          ) : (
            <small>{draft.base}</small>
          )}
          {remote && (
            <>
              <label>
                API Key
                <input
                  type="password"
                  autoComplete="off"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder={t("keepKey")}
                />
              </label>
              <small>{t("keyHint")}</small>
              <button className="remove" onClick={() => save(true)}>
                {t("forgetKey")}
              </button>
            </>
          )}
        </>
      )}
      <p>{t("privacy")}</p>
      {notice && <p role="status">{notice}</p>}
      <div className="flex justify-end gap-2">
        <button onClick={close}>{t("cancel")}</button>
        <button className="primary" onClick={() => save()}>
          {t("save")}
        </button>
      </div>
    </fieldset>
  );
}

export function Approval() {
  const { t } = useTranslation();
  const run = useModel((s) => s.run);
  const preview = run?.preview;
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (preview) ref.current?.showModal();
    else ref.current?.close();
  }, [preview]);
  return (
    <dialog ref={ref} className="approval" onCancel={stop}>
      {preview && (
        <>
          <h2>{t("review")}</h2>
          <p>{preview.destination}</p>
          {run.lookupFailed && <p role="status">{t("lookupFailed")}</p>}
          {!!run.references.length && (
            <p>
              {t("attachedRefs")} ·{" "}
              {run.references
                .map((r) => (r.kind === "trip" ? t("tripRef") : r.title))
                .join(" · ")}
            </p>
          )}
          <pre>{JSON.stringify(preview.request, null, 2)}</pre>
          {!!run.references.length && (
            <button
              onClick={() => {
                stop();
                void submitModel([]);
              }}
            >
              {t("reviewWithout")}
            </button>
          )}
          <div className="flex justify-end gap-2">
            <button onClick={stop}>{t("cancel")}</button>
            <button className="primary" onClick={() => generate(true)}>
              {t("approve")}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
