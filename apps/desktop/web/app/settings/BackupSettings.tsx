import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDisk } from "../../chat/workspace";
import { syncMemory } from "@agent-runtime/memory/projection";
import { useWiki } from "../../knowledge/wiki";

type Entry = { id: string; created: number; bytes: number };
type Action = "create_backup" | "restore_backup" | "delete_backup";

export function BackupSettings({ blocked }: { blocked: boolean }) {
  const { t, i18n } = useTranslation();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selected, setSelected] = useState("");
  const [confirm, setConfirm] = useState<Action>();
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const indexing = useWiki((s) => !!s.pending.length);
  const diskError = useDisk((s) => s.error);
  const recovery = diskError === "loadError";
  const disabled = blocked || indexing || (!!diskError && !recovery);

  useEffect(() => {
    let live = true;
    void invoke<Entry[]>("list_backups").then(
      (list) => {
        if (!live) return;
        setEntries(list);
        setSelected(list[0]?.id ?? "");
        setBusy(false);
      },
      () => {
        if (live) {
          setMessage("backupError");
          setBusy(false);
        }
      },
    );
    return () => {
      live = false;
    };
  }, []);

  async function run(action: Action) {
    if (busy || disabled) return;
    setBusy(true);
    setMessage("");
    setConfirm(undefined);
    try {
      if (action !== "delete_backup" && !recovery) await syncMemory();
      const id = await invoke<string | null>(
        action,
        action === "create_backup"
          ? {}
          : action === "restore_backup"
            ? { id: selected, recovery }
            : { id: selected },
      );
      if (action === "restore_backup") return;
      const list = await invoke<Entry[]>("list_backups");
      setEntries(list);
      setSelected(id ?? list[0]?.id ?? "");
      setMessage(action === "create_backup" ? "backupSaved" : "backupDeleted");
    } catch (e) {
      setMessage(e === "backupInvalid" ? "backupInvalid" : "backupError");
    }
    setBusy(false);
  }
  return (
    <details className="backups">
      <summary>{t("localBackups")}</summary>
      <p>{t("backupDescription")}</p>
      <fieldset disabled={disabled || busy}>
        <button disabled={recovery} onClick={() => void run("create_backup")}>
          {t("createBackup")}
        </button>
        {entries.length > 0 && (
          <>
            <label>
              {t("backupDate")}
              <select
                value={selected}
                onChange={(event) => {
                  setSelected(event.target.value);
                  setConfirm(undefined);
                  setMessage("");
                }}
              >
                {entries.map((item) => (
                  <option key={item.id} value={item.id}>
                    {new Date(item.created).toLocaleString(i18n.language)} ·{" "}
                    {(item.bytes / 1048576).toFixed(2)} MB
                  </option>
                ))}
              </select>
            </label>
            {confirm ? (
              <>
                <p role="alert">
                  {t(
                    confirm === "restore_backup"
                      ? recovery
                        ? "backupRecoveryWarning"
                        : "backupRestoreWarning"
                      : "backupDeleteWarning",
                  )}
                </p>
                <div className="flex gap-2">
                  <button onClick={() => setConfirm(undefined)}>
                    {t("cancel")}
                  </button>
                  <button className="primary" onClick={() => void run(confirm)}>
                    {t(
                      confirm === "restore_backup"
                        ? "restoreRestart"
                        : "deleteBackup",
                    )}
                  </button>
                </div>
              </>
            ) : (
              <div className="flex gap-2">
                <button
                  onClick={() => {
                    setMessage("");
                    setConfirm("restore_backup");
                  }}
                >
                  {t("restoreBackup")}
                </button>
                <button
                  disabled={recovery}
                  className="remove"
                  onClick={() => {
                    setMessage("");
                    setConfirm("delete_backup");
                  }}
                >
                  {t("deleteBackup")}
                </button>
              </div>
            )}
          </>
        )}
      </fieldset>
      <small role="status">
        {busy
          ? t("backupBusy")
          : disabled
            ? t("backupBlocked")
            : message && t(message)}
      </small>
    </details>
  );
}
