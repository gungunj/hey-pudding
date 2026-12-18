import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileText, Upload, LockKeyhole, Link2 } from "lucide-react";
import { cancelWiki } from "./wiki";
import { type Note } from "../notes/notes";

export type Material = {
  id: string;
  name: string;
  kind: "text" | "png" | "jpeg" | "pdf";
  size: number;
  vault?: boolean;
  searchable?: boolean;
};
export const catalog = () => invoke<Material[]>("list_materials");

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = reader.onabort = () => reject("materialError");
    reader.readAsDataURL(file);
  });
}

export function ImportMaterial({
  compact = false,
  done,
  busy,
  setBusy,
}: {
  compact?: boolean;
  done: (id: string, rows: Material[]) => void;
  busy: boolean;
  setBusy: (v: boolean) => void;
}) {
  const { t } = useTranslation();

  const [error, setError] = useState("");
  const [over, setOver] = useState(false);
  const [url, setUrl] = useState("");
  async function addUrl() {
    const trimmed = url.trim();
    if (busy || !trimmed) return;
    setBusy(true);
    setError("");
    try {
      const item = await invoke<{ id: string; name: string }>("import_url", {
        url: trimmed,
      });
      setUrl("");
      done(item.id, await catalog());
    } catch (e) {
      setError(
        e === "urlInvalid" || e === "urlFetchError" ? e : "materialError",
      );
    } finally {
      setBusy(false);
    }
  }
  async function add(files?: FileList) {
    if (busy) return;
    const file = files?.[0];
    if (
      files &&
      (!file ||
        files.length !== 1 ||
        !file.size ||
        file.size > 16 * 1024 * 1024)
    ) {
      setError("materialInvalid");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const id = file
        ? await invoke<string>("import_material", {
            name: file.name,
            encoded: await readFile(file),
          })
        : await invoke<string | null>("choose_material");
      if (id) done(id, await catalog());
    } catch (e) {
      setError(
        e === "pickerUnavailable" || e === "materialInvalid"
          ? e
          : "materialError",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        disabled={busy}
        className={compact ? "lib-add" : "material-drop"}
        title={t("fileFormats")}
        data-over={over}
        onClick={() => void add()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void add(e.dataTransfer.files);
        }}
      >
        <Upload />
        <span>
          {t(busy ? "importing" : compact ? "addSources" : "importFile")}
          {!compact && <small>{t("fileFormats")}</small>}
        </span>
      </button>
      {!compact && (
        <form
          className="url-capture"
          onSubmit={(e) => {
            e.preventDefault();
            void addUrl();
          }}
        >
          <Link2 size={15} />
          <input
            type="url"
            value={url}
            disabled={busy}
            aria-label={t("captureUrl")}
            placeholder={t("urlPlaceholder")}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button type="submit" disabled={busy || !url.trim()}>
            {t("captureUrl")}
          </button>
        </form>
      )}
      {error && <p role="alert">{t(error)}</p>}
    </>
  );
}

export function MaterialView({
  item,
  close,
  manage,
  linked,
  choose,
  removed,
}: {
  item: Material;
  close: () => void;
  manage: boolean;
  linked: Note[];
  choose: (note: Note) => void;
  removed: () => void;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [searchable, setSearchable] = useState(item.searchable);
  const [content, setContent] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [failed, setFailed] = useState(false);
  async function read() {
    setBusy(true);
    setFailed(false);
    try {
      setContent(await invoke<string>("read_material", { id: item.id }));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    dialog.current?.showModal();
    if (item.kind !== "pdf") void read();
  }, []);
  return (
    <dialog
      className="notes material-view"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (confirm) setConfirm(false);
        else close();
      }}
      aria-labelledby="material-name"
    >
      <h2 id="material-name">{item.name}</h2>
      <small>
        <LockKeyhole size={14} />
        {t("readOnlyHint")}
      </small>
      {item.kind !== "text" &&
        (searchable ? (
          <small>{t("attachmentIndexed")}</small>
        ) : (
          <button
            className="note-link"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setFailed(false);
              try {
                await invoke("index_attachment", { id: item.id });
                setSearchable(true);
              } catch {
                setFailed(true);
              } finally {
                setBusy(false);
              }
            }}
          >
            {t("indexAttachment")}
          </button>
        ))}
      {item.kind === "pdf" ? (
        <button className="note-link" disabled={busy} onClick={read}>
          {t("quickLook")}
        </button>
      ) : (
        content !== undefined &&
        (item.kind === "text" ? (
          <pre tabIndex={0}>{content}</pre>
        ) : (
          <img src={content} alt={item.name} onError={() => setFailed(true)} />
        ))
      )}
      {failed && <p role="alert">{t("materialError")}</p>}
      {manage && linked.length > 0 && (
        <div className="note-list">
          <small>{t("linkedNotes")}</small>
          {linked.map((n) => (
            <button key={n.id} onClick={() => choose(n)}>
              <FileText />
              <span className="truncate">{n.text.split("\n")[0]}</span>
            </button>
          ))}
        </div>
      )}
      {confirm ? (
        <>
          <p>{t("removeMaterialHint")}</p>
          <footer>
            <button onClick={() => setConfirm(false)} disabled={busy}>
              {t("cancel")}
            </button>
            <button
              disabled={busy}
              className="remove"
              onClick={async () => {
                setBusy(true);
                try {
                  cancelWiki(item.id);
                  await invoke("remove_material", { id: item.id });
                  removed();
                } catch {
                  setFailed(true);
                  setBusy(false);
                }
              }}
            >
              {t("removeMaterial")}
            </button>
          </footer>
        </>
      ) : (
        <footer>
          {manage && !item.vault && (
            <button
              className="remove"
              disabled={busy}
              onClick={() => setConfirm(true)}
            >
              {t("removeMaterial")}
            </button>
          )}
          <button onClick={close}>{t("close")}</button>
        </footer>
      )}
    </dialog>
  );
}
