import { invoke } from "@tauri-apps/api/core";
import { readMaterial } from "@desktop/knowledge/materialClient";

export async function readEvidenceSource(
  kind: "wiki" | "material",
  nativeKey: string,
  revision: string,
): Promise<string | undefined> {
  if (kind === "wiki") {
    const revisions = await invoke<{ version: number; body: string }[]>(
      "wiki_revisions",
      { page: nativeKey },
    );
    return revisions.find((v) => String(v.version) === revision)?.body;
  }
  return readMaterial(nativeKey);
}
