import { invoke } from "@tauri-apps/api/core";
import { automaticWiki } from "./wikiPolicy";
import type { Profile } from "@agent-runtime/pi/models";
import { updateWiki } from "./wiki";

export type DropPayload =
  | { kind: "url"; url: string }
  | { kind: "file"; name: string; encoded: string };

export type CapturedItem = {
  id: string;
  name: string;
};

const MAX_FILE_BYTES = 16 * 1024 * 1024;

export function extractUrlFromText(text: string): string | undefined {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (/^https?:\/\/\S+$/i.test(line)) return line;
  }
  return undefined;
}

export function extractDroppedUrl(dt: DataTransfer): string | undefined {
  return (
    extractUrlFromText(dt.getData("text/uri-list") || "") ||
    extractUrlFromText(dt.getData("text/plain") || "")
  );
}

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = reader.onabort = () => reject("materialError");
    reader.readAsDataURL(file);
  });
}

export async function readDropPayload(
  dt: DataTransfer,
): Promise<DropPayload | undefined> {
  if (dt.files?.length) {
    const file = dt.files[0];
    if (dt.files.length !== 1 || !file.size || file.size > MAX_FILE_BYTES) {
      throw "materialInvalid";
    }
    return {
      kind: "file",
      name: file.name,
      encoded: await readFileBase64(file),
    };
  }
  const url = extractDroppedUrl(dt);
  if (url) return { kind: "url", url };
  return undefined;
}

export async function capturePayload(
  payload: DropPayload,
  wikiProfile?: Profile,
): Promise<CapturedItem> {
  let result: CapturedItem;
  if (payload.kind === "url") {
    result = await invoke<CapturedItem>("import_url", { url: payload.url });
  } else {
    const id = await invoke<string>("import_material", {
      name: payload.name,
      encoded: payload.encoded,
    });
    result = { id, name: payload.name };
  }
  if (automaticWiki(wikiProfile)) {
    void updateWiki(result.id, wikiProfile);
  }
  return result;
}
