import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  loadProfile,
  presets,
  saveProfile,
  useModel,
  type Provider,
} from "@agent-runtime/pi/models";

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
              onChange={(e) =>
                setDraft({ ...draft, model: e.target.value, autoWiki: false })
              }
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
                  setDraft({ ...draft, base: e.target.value, autoWiki: false });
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
                {t("keyStorage")}
                <select
                  value={draft.sessionOnly ? "session" : "keychain"}
                  onChange={(e) => {
                    setDraft({
                      ...draft,
                      sessionOnly: e.target.value === "session",
                    });
                    setNotice("");
                  }}
                >
                  <option value="keychain">{t("keychain")}</option>
                  <option value="session">{t("sessionOnly")}</option>
                </select>
              </label>
              <label>
                API Key
                <input
                  type="password"
                  autoComplete="off"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder={t(
                    draft.sessionOnly ? "temporaryKey" : "keepKey",
                  )}
                />
              </label>
              <small>
                {t(draft.sessionOnly ? "sessionKeyHint" : "keyHint")}
              </small>
              <button className="remove" onClick={() => save(true)}>
                {t(draft.sessionOnly ? "clearSessionKey" : "forgetKey")}
              </button>
              <label>
                {t("cloudRetrieval")}
                <select
                  value={draft.autoRefs ? "auto" : "manual"}
                  onChange={(e) =>
                    setDraft({ ...draft, autoRefs: e.target.value === "auto" })
                  }
                >
                  <option value="manual">{t("manualOnly")}</option>
                  <option value="auto">{t("reviewAuto")}</option>
                </select>
              </label>
              <label>
                {t("wikiCloud")}
                <select
                  value={draft.autoWiki ? "auto" : "manual"}
                  onChange={(e) =>
                    setDraft({ ...draft, autoWiki: e.target.value === "auto" })
                  }
                >
                  <option value="manual">{t("wikiManual")}</option>
                  <option value="auto">{t("wikiAutomatic")}</option>
                </select>
              </label>
              <small>
                {t("wikiPermission", { base: draft.base, model: draft.model })}
              </small>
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
