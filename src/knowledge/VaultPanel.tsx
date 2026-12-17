import { invoke } from "@tauri-apps/api/core";
import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { FolderLock, RefreshCw, Unplug, FolderOutput, Undo2 } from "lucide-react";
import { create } from "zustand";
import {
  formatWikiMarkdown,
  useWiki,
  wikiPages,
  type Revision,
} from "./wiki";
import type { Material } from "./Materials";

type Vault = {
  name: string;
  count: number;
  skipped: number;
  token: string;
  exported?: number;
};
export type ExportReport = {
  written: number;
  unchanged: number;
  conflicts: string[];
};
export type UndoReport = {
  removed: number;
  preserved: number;
};
type Operation = "mount_vault" | "refresh_vault" | "detach_vault";
type VaultState = {
  vault?: Vault | null;
  busy: boolean;
  error?: string;
  notice?: string;
  exportReport?: ExportReport;
  undoReport?: UndoReport;
  revision: number;
};
export const useVault = create<VaultState>(() => ({
  busy: false,
  revision: 0,
}));

export async function syncVault(operation?: Operation) {
  const { busy, vault } = useVault.getState();
  if (busy) return;
  useVault.setState({
    busy: true,
    error: undefined,
    notice: undefined,
    exportReport: undefined,
    undoReport: undefined,
  });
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

export async function exportVaultWiki(materials: Material[]) {
  const { busy, vault } = useVault.getState();
  if (busy || !vault) return;
  useVault.setState({
    busy: true,
    error: undefined,
    notice: undefined,
    exportReport: undefined,
    undoReport: undefined,
  });
  try {
    const files = new Map(materials.map((m) => [m.id, m]));
    const records = useWiki
      .getState()
      .records.filter((r) => files.has(r.source));
    const revisionRows = await invoke<Revision[]>("wiki_revisions", {
      page: null,
    });
    const revisions = new Map(revisionRows.map((r) => [r.page, r]));
    const pages = wikiPages(records, revisions);
    const payload = [...pages.values()].map((page) =>
      formatWikiMarkdown(page, files, revisions.get(page.key), pages),
    );
    const report = await invoke<ExportReport>("export_vault_wiki", {
      token: vault.token,
      pages: payload,
    });
    const current = await invoke<Vault | null>("vault_status");
    useVault.setState({
      vault: current,
      exportReport: report,
      notice: "vaultExported",
    });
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

export async function undoVaultExports() {
  const { busy, vault } = useVault.getState();
  if (busy || !vault) return;
  useVault.setState({
    busy: true,
    error: undefined,
    notice: undefined,
    exportReport: undefined,
    undoReport: undefined,
  });
  try {
    const report = await invoke<UndoReport>("undo_vault_exports", {
      token: vault.token,
    });
    const current = await invoke<Vault | null>("vault_status");
    useVault.setState({
      vault: current,
      undoReport: report,
      notice: "vaultExportUndone",
    });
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

export function VaultPanel({
  disabled,
  materials = [],
  wikiCount = 0,
}: {
  disabled: boolean;
  materials?: Material[];
  wikiCount?: number;
}) {
  const { t } = useTranslation();
  const { vault, busy, error, notice, exportReport, undoReport } = useVault();
  const [confirm, setConfirm] = useState(false);
  const [confirmExport, setConfirmExport] = useState(false);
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
          !confirm &&
          !confirmExport && (
            <>
              <button
                disabled={blocked}
                onClick={() => void syncVault("refresh_vault")}
              >
                <RefreshCw />
                {t("vaultRefresh")}
              </button>
              {wikiCount > 0 && (
                <button
                  disabled={blocked}
                  onClick={() => setConfirmExport(true)}
                >
                  <FolderOutput />
                  {t("vaultExportAction")}
                </button>
              )}
              {(vault.exported ?? 0) > 0 && (
                <button
                  disabled={blocked}
                  onClick={() => void undoVaultExports()}
                >
                  <Undo2 />
                  {t("vaultUndoExport")}
                </button>
              )}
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
      ) : vault && confirmExport ? (
        <div className="vault-row">
          <small className="vault-heading">
            {t("vaultExportHint", { count: wikiCount })}
          </small>
          <button onClick={() => setConfirmExport(false)}>{t("cancel")}</button>
          <button
            disabled={blocked}
            onClick={() => {
              setConfirmExport(false);
              void exportVaultWiki(materials);
            }}
          >
            {t("vaultExportConfirm")}
          </button>
        </div>
      ) : (
        vault && (
          <small>
            {t("vaultHint")}
            {(vault.exported ?? 0) > 0 &&
              " · " + t("vaultExportedCount", { count: vault.exported })}
          </small>
        )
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
          {busy
            ? t("vaultBusy")
            : exportReport
              ? t("vaultExportResult", {
                  written: exportReport.written,
                  unchanged: exportReport.unchanged,
                  conflicts: exportReport.conflicts.length,
                }) +
                (exportReport.conflicts.length
                  ? ` (${exportReport.conflicts.join(", ")})`
                  : "")
              : undoReport
                ? t("vaultUndoResult", {
                    removed: undoReport.removed,
                    preserved: undoReport.preserved,
                  })
                : notice && t(notice)}
        </small>
      )}
    </section>
  );
}
