import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Plus, Search, Trash2, X } from "lucide-react";
import {
  accountKey,
  inferProviderKind,
  listSavedAccounts,
  memoryExtractionPermission,
  loadProviderEntries,
  presets,
  saveProfile,
  saveProviderEntries,
  useModel,
  type Provider,
  type ProviderEntry,
} from "@agent-runtime/pi/models";

const isRemote = (provider: Provider) =>
  provider !== "demo" && provider !== "ollama";

const isEntryActive = (entry: ProviderEntry, active: { provider: Provider; base: string; model: string }) =>
  entry.provider === active.provider &&
  entry.base.trim().replace(/\/+$/, "") === active.base.trim().replace(/\/+$/, "") &&
  entry.model === active.model;

const newEntryId = () => `provider-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

function emptyDraft(): ProviderEntry {
  return {
    id: newEntryId(),
    name: "",
    provider: "custom",
    base: "",
    model: "",
    models: [],
    autoRefs: false,
    autoWiki: false,
  };
}

export function ModelSettings({ close: _close }: { close: () => void }) {
  const { t } = useTranslation();
  const active = useModel((s) => s.profile);
  const [entries, setEntries] = useState<ProviderEntry[]>(() =>
    loadProviderEntries(),
  );
  const [savedAccounts, setSavedAccounts] = useState<Set<string>>(
    () => new Set(),
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<ProviderEntry | null>(null);
  const [choice, setChoice] = useState<{ account: string; enabled: boolean }>();
  const account = draft ? accountKey(draft) : "";
  const [readError, setReadError] = useState(false);
  const draftProvider = draft?.provider;
  const draftBase = draft?.base;
  useEffect(() => {
    let live = true;
    setChoice(undefined);
    setReadError(false);
    if (!draftProvider || draftProvider === "demo" || !draftBase) return;
    void memoryExtractionPermission({ provider: draftProvider, base: draftBase, model: "" })
      .then((saved) => {
        if (live) setChoice({ account, enabled: saved });
      })
      .catch(() => { if (live) setReadError(true); });
    return () => { live = false; };
  }, [account, draftProvider, draftBase, editingId]);
  const [key, setKey] = useState("");
  const [search, setSearch] = useState("");
  const [addingModel, setAddingModel] = useState(false);
  const [newModel, setNewModel] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [noticeId, setNoticeId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void listSavedAccounts().then((list) => {
      if (alive) setSavedAccounts(new Set(list));
    });
    return () => {
      alive = false;
    };
  }, []);

  const refreshAccounts = async () => {
    setSavedAccounts(new Set(await listSavedAccounts()));
  };

  const resetEditor = () => {
    setEditingId(null);
    setCreating(false);
    setDraft(null);
    setKey("");
    setSearch("");
    setAddingModel(false);
    setNewModel("");
    setNotice("");
    setNoticeId(null);
  };

  const startCreate = () => {
    if (creating) {
      resetEditor();
      return;
    }
    const blank = emptyDraft();
    setCreating(true);
    setEditingId(blank.id);
    setDraft(blank);
    setKey("");
    setSearch("");
    setAddingModel(false);
    setNewModel("");
    setNotice("");
    setNoticeId(null);
  };

  const toggleEdit = (entry: ProviderEntry) => {
    if (!creating && editingId === entry.id) {
      resetEditor();
      return;
    }
    setCreating(false);
    setEditingId(entry.id);
    setDraft({ ...entry, models: [...entry.models] });
    setKey("");
    setSearch("");
    setAddingModel(false);
    setNewModel("");
    setNotice("");
    setNoticeId(null);
  };

  const quickFill = (kind: Provider, label: string) => {
    if (!draft) return;
    const base = presets[kind].base;
    setDraft({
      ...draft,
      name: draft.name.trim() || label,
      provider: kind,
      base,
      autoWiki: false,
    });
    setKey("");
  };

  const useEntry = async (entry: ProviderEntry) => {
    setSaving(true);
    setNotice("");
    setNoticeId(entry.id);
    try {
      await saveProfile(entry, "");
      await refreshAccounts();
    } catch (e) {
      setNotice(t(typeof e === "string" ? e : "connection"));
    } finally {
      setSaving(false);
    }
  };

  const saveDraft = async (forget = false) => {
    if (!draft) return;
    setSaving(true);
    setNotice("");
    setNoticeId(draft.id);
    const cleanBase = draft.base.trim().replace(/\/+$/, "");
    const cleanProvider: Provider =
      draft.provider === "demo" ? "demo" : inferProviderKind(cleanBase);
    const cleanModel = draft.model.trim();
    const normalized: ProviderEntry = {
      ...draft,
      name: draft.name.trim() || cleanBase || cleanProvider,
      provider: cleanProvider,
      base: cleanProvider === "demo" ? "" : cleanBase,
      model: cleanModel,
      models: cleanModel
        ? Array.from(new Set([...draft.models, cleanModel]))
        : draft.models,
    };
    try {
      const original = entries.find((entry) => entry.id === normalized.id);
      if (original && original.provider !== "demo" &&
          accountKey(original) !== accountKey(normalized) &&
          !entries.some((entry) => entry.id !== original.id && accountKey(entry) === accountKey(original))) {
        await memoryExtractionPermission(original, true);
      }
      await saveProfile(normalized, key, forget,
        choice?.account === accountKey(normalized) ? choice.enabled : undefined);
      setKey("");
      await refreshAccounts();
      if (forget) {
        setChoice({ account, enabled: false });
        setNotice(t("removed"));
      } else {
        const nextEntries = creating
          ? [...entries, normalized]
          : entries.map((item) => (item.id === normalized.id ? normalized : item));
        setEntries(nextEntries);
        saveProviderEntries(nextEntries);
        resetEditor();
      }
    } catch (e) {
      setNotice(t(typeof e === "string" ? e : "connection"));
    } finally {
      setSaving(false);
    }
  };

  const deleteEntry = async (id: string) => {
    if (entries.length <= 1) return;
    const next = entries.filter((item) => item.id !== id);
    const removed = entries.find((entry) => entry.id === id);
    if (removed && removed.provider !== "demo" &&
        !next.some((entry) => accountKey(entry) === accountKey(removed))) {
      try {
        await memoryExtractionPermission(removed, true);
      } catch {
        setNoticeId(id);
        setNotice(t("storageError"));
        return;
      }
    }
    setEntries(next);
    saveProviderEntries(next);
    resetEditor();
  };

  const addModel = () => {
    if (!draft) return;
    const trimmed = newModel.trim();
    if (!trimmed) return;
    const nextModels = draft.models.includes(trimmed)
      ? draft.models
      : [...draft.models, trimmed];
    setDraft({
      ...draft,
      model: trimmed,
      models: nextModels,
      autoWiki: false,
    });
    setNewModel("");
    setAddingModel(false);
    setSearch("");
  };

  const removeModel = (id: string) => {
    if (!draft) return;
    const nextModels = draft.models.filter((m) => m !== id);
    setDraft({
      ...draft,
      models: nextModels,
      model: draft.model === id ? (nextModels[0] ?? "") : draft.model,
      autoWiki: draft.model === id ? false : draft.autoWiki,
    });
  };

  const renderEditor = (current: ProviderEntry, isNew: boolean) => {
    const remote = isRemote(current.provider);
    const ready =
      !remote || (!!current.base && savedAccounts.has(accountKey(current)));
    const q = search.trim().toLowerCase();
    const filtered = q
      ? current.models.filter((m) => m.toLowerCase().includes(q))
      : current.models;

    return (
      <div className="model-card-body">
        <div className="model-section">
          <label className="model-field" htmlFor={`provider-name-${current.id}`}>
            <span>{t("providerName")}</span>
            <input
              id={`provider-name-${current.id}`}
              className="model-input"
              value={current.name}
              onChange={(e) =>
                setDraft({ ...current, name: e.target.value })
              }
              placeholder={t("providerNamePlaceholder")}
            />
          </label>
          {isNew && (
            <div className="model-quick-pills">
              <small>{t("quickFill")}</small>
              <button
                type="button"
                onClick={() => quickFill("deepseek", "DeepSeek")}
              >
                DeepSeek
              </button>
              <button
                type="button"
                onClick={() => quickFill("openai", "OpenAI")}
              >
                OpenAI
              </button>
              <button
                type="button"
                onClick={() => quickFill("ollama", "Ollama")}
              >
                Ollama
              </button>
              <button
                type="button"
                onClick={() => quickFill("demo", t("demo"))}
              >
                {t("demo")}
              </button>
            </div>
          )}
        </div>

        {remote && (
          <div className="model-section">
            <div className="model-key-row">
              <label htmlFor={`api-key-${current.id}`}>API Key</label>
              <div className="model-key-meta">
                <span className={`model-key-status${ready ? " ready" : ""}`}>
                  {ready ? t("keySaved") : t("keyNotSet")}
                </span>
                {ready && (
                  <button
                    type="button"
                    className="remove"
                    onClick={() => saveDraft(true)}
                  >
                    {t("forgetKey")}
                  </button>
                )}
              </div>
            </div>
            <input
              id={`api-key-${current.id}`}
              className="model-input"
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={ready ? t("keepKey") : t("enterKey")}
            />
            <small>{t("keyHint")}</small>
          </div>
        )}

        {current.provider !== "demo" && (
          <>
            <div className="model-section model-catalog">
              <div className="model-catalog-head">
                <strong>{t("modelCatalog")}</strong>
                <small>
                  {t("selectedModel", { model: current.model || "—" })}
                </small>
              </div>

              {current.models.length >= 3 && (
                <div className="model-search">
                  <Search size={14} aria-hidden="true" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t("searchModels")}
                    aria-label={t("searchModels")}
                  />
                </div>
              )}

              {filtered.length > 0 ? (
                <div className="model-list" role="listbox">
                  {filtered.map((m) => {
                    const selected = current.model === m;
                    return (
                      <div
                        key={m}
                        className={`model-item${selected ? " selected" : ""}`}
                      >
                        <button
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className="model-item-select"
                          onClick={() =>
                            setDraft({
                              ...current,
                              model: m,
                              autoWiki: false,
                            })
                          }
                        >
                          <span className="model-item-name">{m}</span>
                          {selected && <Check size={14} aria-hidden="true" />}
                        </button>
                        <button
                          type="button"
                          className="model-item-remove"
                          aria-label={t("remove")}
                          onClick={() => removeModel(m)}
                        >
                          <X size={13} aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <small className="model-empty-hint">{t("noModelsYet")}</small>
              )}

              {addingModel ? (
                <div className="model-add-row">
                  <input
                    className="model-input"
                    value={newModel}
                    autoFocus
                    onChange={(e) => setNewModel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addModel();
                      } else if (e.key === "Escape") {
                        setAddingModel(false);
                        setNewModel("");
                      }
                    }}
                    placeholder={t("addModelPlaceholder")}
                  />
                  <button type="button" onClick={addModel}>
                    {t("confirmAdd")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAddingModel(false);
                      setNewModel("");
                    }}
                  >
                    {t("cancel")}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="model-add-btn"
                  onClick={() => setAddingModel(true)}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>{t("addModel")}</span>
                </button>
              )}
            </div>

            <details
              className="model-advanced"
              open={isNew || !current.base}
            >
              <summary>
                <ChevronDown size={14} aria-hidden="true" />
                <span>{t("customSettings")}</span>
              </summary>
              <div className="model-advanced-body">
                <label className="model-field" htmlFor={`api-base-${current.id}`}>
                  <span>{t("apiBase")}</span>
                  <input
                    id={`api-base-${current.id}`}
                    className="model-input"
                    type="url"
                    value={current.base}
                    onChange={(e) => {
                      const nextBase = e.target.value;
                      setDraft({
                        ...current,
                        base: nextBase,
                        provider: inferProviderKind(nextBase),
                        autoWiki: false,
                      });
                      setKey("");
                    }}
                    placeholder="https://example.com/v1"
                  />
                </label>

                {remote && (
                  <>
                    <label className="model-field-row">
                      <span>{t("cloudRetrieval")}</span>
                      <select
                        value={current.autoRefs ? "auto" : "manual"}
                        onChange={(e) =>
                          setDraft({
                            ...current,
                            autoRefs: e.target.value === "auto",
                          })
                        }
                      >
                        <option value="manual">{t("manualOnly")}</option>
                        <option value="auto">{t("reviewAuto")}</option>
                      </select>
                    </label>
                    <label className="model-field-row">
                      <span>{t("wikiCloud")}</span>
                      <select
                        value={current.autoWiki ? "auto" : "manual"}
                        onChange={(e) =>
                          setDraft({
                            ...current,
                            autoWiki: e.target.value === "auto",
                          })
                        }
                      >
                        <option value="manual">{t("wikiManual")}</option>
                        <option value="auto">{t("wikiAutomatic")}</option>
                      </select>
                    </label>
                    <small>
                      {t("wikiPermission", {
                        base: current.base,
                        model: current.model,
                      })}
                    </small>
                  </>
                )}
              </div>
            </details>
          </>
        )}

        {current.provider !== "demo" && current.base && (
          <div className="model-section">
            <label className="model-field-row">
              <input
                type="checkbox"
                disabled={choice?.account !== account}
                checked={choice?.account === account && choice.enabled}
                aria-describedby="memory-permission"
                onChange={(e) => setChoice({ account, enabled: e.target.checked })}
              />{" "}
              {t("modelMemoryExtraction")}
            </label>
            <small id="memory-permission">
              {t(remote ? "cloudMemoryPermission" : "localMemoryPermission", {
                base: current.base,
              })}
            </small>
            {readError && <p role="alert">{t("storageError")}</p>}
          </div>
        )}

        {notice && noticeId === current.id && (
          <p role="status" className="model-notice">
            {notice}
          </p>
        )}

        <div className="model-card-footer">
          <div className="model-footer-left">
            {!isNew && entries.length > 1 && (
              <button
                type="button"
                className="model-delete-btn"
                onClick={() => deleteEntry(current.id)}
              >
                <Trash2 size={13} aria-hidden="true" />
                <span>{t("deleteProvider")}</span>
              </button>
            )}
          </div>
          <div className="model-footer-right">
            <button type="button" onClick={resetEditor}>
              {t("cancel")}
            </button>
            <button
              type="button"
              className="primary"
              disabled={current.provider !== "demo" && choice?.account !== account}
              onClick={() => saveDraft(false)}
            >
              {t("save")}
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <fieldset disabled={saving} className="models">
      <div className="model-header-row">
        <div className="model-header">
          <p>{t("modelSubtitle")}</p>
        </div>
        <button type="button" className="model-add-btn" onClick={startCreate}>
          <Plus size={14} aria-hidden="true" />
          <span>{t("addProvider")}</span>
        </button>
      </div>

      <div className="model-cards">
        {entries.map((entry) => {
          const isOpen = !creating && editingId === entry.id && !!draft;
          const shown = isOpen && draft ? draft : entry;
          const remote = isRemote(shown.provider);
          const ready =
            !remote || (!!shown.base && savedAccounts.has(accountKey(shown)));
          const isActive = isEntryActive(entry, active);

          return (
            <section
              key={entry.id}
              className={`model-card${isOpen ? " open" : ""}${isActive ? " active" : ""}`}
            >
              <div className="model-card-head">
                <div className="model-card-title">
                  <strong>{shown.name}</strong>
                  <span
                    className={`model-dot${ready ? " ready" : ""}`}
                    aria-hidden="true"
                  />
                  {isActive && (
                    <span className="model-badge">{t("activeModel")}</span>
                  )}
                  {!isOpen && shown.provider !== "demo" && shown.model && (
                    <span className="model-current-pill">{shown.model}</span>
                  )}
                </div>
                <div className="model-card-actions">
                  {!isOpen && !isActive && ready && (
                    <button type="button" onClick={() => useEntry(entry)}>
                      {t("useProvider")}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggleEdit(entry)}
                  >
                    {isOpen ? t("collapse") : t("editProvider")}
                  </button>
                </div>
              </div>
              {isOpen && draft && renderEditor(draft, false)}
              {!isOpen && notice && noticeId === entry.id && (
                <p role="status" className="model-notice model-notice-inset">
                  {notice}
                </p>
              )}
            </section>
          );
        })}

        {creating && draft && (
          <section className="model-card open">
            <div className="model-card-head">
              <div className="model-card-title">
                <strong>{draft.name.trim() || t("addProvider")}</strong>
              </div>
            </div>
            {renderEditor(draft, true)}
          </section>
        )}
      </div>

      <p className="model-privacy">{t("privacy")}</p>
    </fieldset>
  );
}
