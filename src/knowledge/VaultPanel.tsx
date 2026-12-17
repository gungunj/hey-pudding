import { invoke } from "@tauri-apps/api/core";
import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { FolderLock, RefreshCw, Unplug } from "lucide-react";
import { create } from "zustand";

type Vault = { name: string; count: number; skipped: number; token: string };
type Operation = "mount_vault" | "refresh_vault" | "detach_vault";
type VaultState = {
  vault?: Vault | null;
  busy: boolean;
  error?: string;
  notice?: string;
  revision: number;
};
export const useVault = create<VaultState>(() => ({
  busy: false,
  revision: 0,
}));

export async function syncVault(operation?: Operation) {
  const { busy, vault } = useVault.getState();
  if (busy) return;
  useVault.setState({ busy: true, error: undefined, notice: undefined });
  try {
    if (operation) {
      const result = await invoke(
        operation,
        vault ? { token: vault.token } : {},
      );
      if (result === false) return;
      useVault.setState((s) => ({
        revision: s.revision + 1,
        notice:
          operation === "detach_vault"
            ? "vaultDetached"
            : operation === "refresh_vault"
              ? "vaultUpdated"
              : "vaultConnected",
      }));
    }
    const current = await invoke<Vault | null>("vault_status");
    useVault.setState({ vault: current });
  } catch (e) {
    const error =
      typeof e === "string" && ["vaultLimit", "vaultChanged"].includes(e)
        ? e
        : "vaultError";
    useVault.setState({ error, notice: undefined });
  } finally {
    useVault.setState({ busy: false });
  }
}

export function VaultPanel({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation();
  const { vault, busy, error, notice } = useVault();
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (useVault.getState().vault === undefined) void syncVault();
  }, []);
  const blocked = disabled || busy;
  return (
    <section
      className="vault-panel"
      aria-label={t("vaultTitle")}
      aria-busy={busy}
    >
      <div className="vault-row">
        <FolderLock size={19} />
        <div className="vault-heading">
          <strong>{vault ? vault.name : t("vaultTitle")}</strong>
          <small>
            {vault
              ? t("vaultCount", { count: vault.count, skipped: vault.skipped })
              : t("vaultIntro")}
          </small>
        </div>
        {vault ? (
          !confirm && (
            <>
              <button
                disabled={blocked}
                onClick={() => void syncVault("refresh_vault")}
              >
                <RefreshCw />
                {t("vaultRefresh")}
              </button>
              <button disabled={blocked} onClick={() => setConfirm(true)}>
                <Unplug />
                {t("vaultDetach")}
              </button>
            </>
          )
        ) : (
          <button
            disabled={blocked || vault === undefined}
            onClick={() => void syncVault("mount_vault")}
          >
            {t("vaultMount")}
          </button>
        )}
      </div>
      {vault && confirm ? (
        <div className="vault-row">
          <small className="vault-heading">{t("vaultDetachHint")}</small>
          <button onClick={() => setConfirm(false)}>{t("cancel")}</button>
          <button
            disabled={blocked}
            className="vault-remove"
            onClick={() => {
              setConfirm(false);
              void syncVault("detach_vault");
            }}
          >
            {t("vaultConfirm")}
          </button>
        </div>
      ) : (
        vault && <small>{t("vaultHint")}</small>
      )}
      {error ? (
        <div role="alert" className="vault-row">
          {t(error)}
          <button disabled={busy} onClick={() => void syncVault()}>
            {t("vaultReload")}
          </button>
        </div>
      ) : (
        <small role="status">
          {busy ? t("vaultBusy") : notice && t(notice)}
        </small>
      )}
    </section>
  );
}
