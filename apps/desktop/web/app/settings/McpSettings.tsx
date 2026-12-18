import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  request,
  type MemoryQueryAction,
  type Scope,
} from "@agent-runtime/memory/client";
import { syncMemory } from "@agent-runtime/memory/projection";
import { errorCode } from "@agent-runtime/ipc";

type Grant = { id: string; client: string; read: number; suggest: number };
type Item = { id: string; title: string; revision: string; shared: number };
type Status = { grants: Grant[]; memories: Item[]; documents: Item[] };
type Credential = { id: string; command: string; token: string };

export function connectionConfig(client: string, c: Credential) {
  const name = "pudding-" + c.id.slice(0, 8);
  const env = { PUDDING_MCP_TOKEN: c.token };
  if (client === "Codex")
    return `[mcp_servers.${name}]\ncommand = ${JSON.stringify(c.command)}\n\n[mcp_servers.${name}.env]\nPUDDING_MCP_TOKEN = ${JSON.stringify(c.token)}`;
  return JSON.stringify(
    {
      mcpServers: {
        [name]: { type: "stdio", command: c.command, args: [], env },
      },
    },
    null,
    2,
  );
}

export function McpSettings({ space }: { space?: Scope }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState(false);
  const [client, setClient] = useState("Codex");
  const [read, setRead] = useState(true);
  const [suggest, setSuggest] = useState(false);
  const [credential, setCredential] = useState<Credential>();
  const config = credential ? connectionConfig(client, credential) : "";
  const [notice, setNotice] = useState("");
  const allowed =
    space?.kind === "project" && space.visibility !== "local_only";
  const scope_id = space?.id;

  useEffect(() => {
    if (!open || !allowed) return;
    let live = true;
    void request<Status>("mcp_status", { scope_id }).then(
      (data) => {
        if (live) setStatus(data);
      },
      () => {
        if (live) setNotice("mcpFailed");
      },
    );
    return () => {
      live = false;
    };
  }, [open, allowed, scope_id]);

  async function change(action: MemoryQueryAction, fields: object) {
    if (busy || !allowed) return;
    setBusy(true);
    setNotice("");
    try {
      await syncMemory();
      const result = await request<Credential>(action, { scope_id, ...fields });
      if (action === "mcp_grant") setCredential(result);
      if (action === "mcp_install") {
        setCredential(undefined);
        setNotice("mcpInstalled");
        return;
      }
      if (action === "mcp_revoke") {
        setCredential(undefined);
        setNotice("mcpRevoked");
      }
      setStatus(await request<Status>("mcp_status", { scope_id }));
      if (action === "mcp_grant") await syncMemory(true);
    } catch (e) {
      setNotice(
        errorCode(e) === "mcpMissing"
          ? "mcpMissing"
          : action === "mcp_install"
            ? "mcpInstallFailed"
            : "mcpFailed",
      );
    } finally {
      setBusy(false);
    }
  }

  function shares(kind: "memory" | "document", items: Item[]) {
    if (!items.length) return null;
    return (
      <details>
        <summary>
          {t(kind === "memory" ? "mcpMemories" : "mcpDocs")} ·{" "}
          {items.filter((i) => i.shared).length}/{items.length}
        </summary>
        <div className="mcp-items">
          {items.map((item) => (
            <label key={item.id}>
              <span>{item.title}</span>
              <input
                type="checkbox"
                checked={!!item.shared}
                onChange={(e) =>
                  void change("mcp_share", {
                    kind,
                    id: item.id,
                    revision: item.revision,
                    shared: e.target.checked,
                  })
                }
              />
            </label>
          ))}
        </div>
      </details>
    );
  }
  return (
    <details
      className="backups mcp"
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (!e.currentTarget.open) setCredential(undefined);
      }}
    >
      <summary>{t("mcpTitle")}</summary>
      {!allowed ? (
        <p>{t("mcpProject")}</p>
      ) : (
        <>
          <p>{t("mcpHint", { project: space.label })}</p>
          <fieldset disabled={busy || !status}>
            {status?.grants.map((g) => (
              <div className="mcp-grant" key={g.id}>
                <span>
                  {g.client} · {g.id.slice(0, 8)}
                  <br />
                  <small>
                    {[
                      g.read ? t("mcpRead") : "",
                      g.suggest ? t("mcpSuggest") : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </span>
                <button
                  className="remove"
                  onClick={() => void change("mcp_revoke", { id: g.id })}
                >
                  {t("mcpRevoke")}
                </button>
              </div>
            ))}
            <label>
              {t("mcpClient")}
              <select
                disabled={!!config}
                value={client}
                onChange={(e) => {
                  setClient(e.target.value);
                  setCredential(undefined);
                }}
              >
                {["Codex", "Claude Code", "Cursor"].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label>
              {t("mcpRead")}
              <input
                type="checkbox"
                disabled={!!config}
                checked={read}
                onChange={(e) => setRead(e.target.checked)}
              />
            </label>
            <label>
              {t("mcpSuggest")}
              <input
                type="checkbox"
                disabled={!!config}
                checked={suggest}
                onChange={(e) => setSuggest(e.target.checked)}
              />
            </label>
            {!config ? (
              <button
                disabled={!read && !suggest}
                onClick={() =>
                  void change("mcp_grant", { client, read, suggest })
                }
              >
                {t("mcpGenerate")}
              </button>
            ) : (
              <>
                <p>
                  {t("mcpSecret", {
                    file:
                      client === "Codex"
                        ? "~/.codex/config.toml"
                        : client === "Cursor"
                          ? "~/.cursor/mcp.json"
                          : "~/.claude.json",
                  })}
                </p>
                <button
                  className="primary"
                  onClick={() =>
                    void change("mcp_install", { token: credential?.token })
                  }
                >
                  {t("mcpInstall")}
                </button>
                <button
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(config);
                      setNotice("mcpCopied");
                    } catch {
                      setNotice("mcpManual");
                    }
                  }}
                >
                  {t("mcpCopy")}
                </button>
                <button
                  onClick={() => {
                    setCredential(undefined);
                    setNotice("");
                  }}
                >
                  {t("close")}
                </button>
                {notice === "mcpManual" && (
                  <textarea
                    readOnly
                    value={config}
                    aria-label={t("mcpCopy")}
                    onFocus={(e) => e.target.select()}
                  />
                )}
              </>
            )}
            {status?.grants.some((g) => g.read) ? (
              <>
                <p>{t("mcpSharing")}</p>
                {shares("memory", status.memories)}
                {shares("document", status.documents)}
                {!status.memories.length && !status.documents.length && (
                  <small>{t("mcpEmpty")}</small>
                )}
              </>
            ) : null}
          </fieldset>
          <small role="status">{notice && t(notice)}</small>
        </>
      )}
    </details>
  );
}
