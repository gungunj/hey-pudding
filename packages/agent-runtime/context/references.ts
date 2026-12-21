import { describe, type Memory } from "@agent-runtime/memory/records";
import { invoke } from "@tauri-apps/api/core";
import { validDates, type Trip } from "@agent-runtime/memory/memory";
import {
  wikiTopics,
  type Contribution,
  type Revision,
} from "@desktop/knowledge/wiki";

export type WikiRef = {
  kind: "wiki";
  title: string;
  sources?: string[];
  version: number | null;
  excerpt: string;
};
export type TripRef = {
  kind: "trip";
  start: string;
  end: string;
  zone: string;
  note?: string;
};
export function memoryRef(m: Memory) {
  return {
    kind: "memory" as const,
    id: m.id,
    category: m.category,
    excerpt: describe(m),
  };
}
export type Reference = WikiRef | TripRef | ReturnType<typeof memoryRef>;

export function confirmedTrip(trip?: Trip): TripRef | undefined {
  if (
    trip?.outbound === false ||
    !trip?.confirmed ||
    !validDates(trip.start, trip.end, trip.zone)
  )
    return;
  const { start, end, zone, note } = trip;
  return {
    kind: "trip",
    start,
    end,
    zone,
    ...(note?.trim() ? { note: note.trim() } : {}),
  };
}

export function excerpts(
  records: Contribution[],
  edits: Revision[],
): WikiRef[] {
  const revisions = new Map(edits.map((r) => [r.page, r]));
  return [...wikiTopics(records).values()].map((page) => {
    const revision = revisions.get(page.key);
    const body =
      revision?.body ??
      page.overview?.text ??
      page.claims.map((c) => c.summary).join("\n");
    let offset = 0;
    const sources =
      page.overview?.sources ??
      page.claims
        .filter((c) => {
          const start = offset;
          offset += Array.from(c.summary).length + 1;
          return start < 1400;
        })
        .map((c) => c.source);
    // Keep the exact preview within the Rust byte budget, including the ellipsis.
    const chars = Array.from(body.slice(0, 2802));
    return {
      kind: "wiki",
      title: page.title,
      ...(revision ? {} : { sources: [...new Set(sources)] }),
      version: revision?.version ?? null,
      excerpt: chars.length > 1400 ? chars.slice(0, 1400).join("") + "…" : body,
    };
  });
}
export async function readSources() {
  const [records, edits] = await Promise.all([
    invoke<Contribution[]>("list_wiki"),
    invoke<Revision[]>("wiki_revisions", { page: null }),
  ]);
  return { records, edits };
}
export async function readWiki() {
  const { records, edits } = await readSources();
  return excerpts(records, edits);
}
export function sameRef(a?: Reference, b?: Reference) {
  if (!a || !b) return false;
  if (a.kind === "memory")
    return (
      b.kind === "memory" &&
      a.id === b.id &&
      a.category === b.category &&
      a.excerpt === b.excerpt
    );
  if (a.kind === "trip")
    return (
      b.kind === "trip" &&
      a.start === b.start &&
      a.end === b.end &&
      a.zone === b.zone &&
      (a.note ?? undefined) === (b.note ?? undefined)
    );
  return (
    b.kind === "wiki" &&
    a.title === b.title &&
    a.version === b.version &&
    JSON.stringify(a.sources ?? []) === JSON.stringify(b.sources ?? []) &&
    a.excerpt === b.excerpt
  );
}
