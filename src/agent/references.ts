import { invoke } from "@tauri-apps/api/core";
import { validDates, type Trip } from "../memory/memory";
import { wikiTopics, type Contribution, type Revision } from "../knowledge/wiki";

export type WikiRef = {
  kind: "wiki";
  title: string;
  version: number | null;
  excerpt: string;
};
export type TripRef = {
  kind: "trip";
  start: string;
  end: string;
  zone: string;
};
export type Reference = WikiRef | TripRef;

export function confirmedTrip(trip?: Trip): TripRef | undefined {
  if (!trip?.confirmed || !validDates(trip.start, trip.end, trip.zone)) return;
  const { start, end, zone } = trip;
  return { kind: "trip", start, end, zone };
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
    // Keep the exact preview within the Rust byte budget, including the ellipsis.
    const chars = Array.from(body.slice(0, 2802));
    return {
      kind: "wiki",
      title: page.title,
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
  if (a.kind === "trip")
    return (
      b.kind === "trip" &&
      a.start === b.start &&
      a.end === b.end &&
      a.zone === b.zone
    );
  return (
    b.kind === "wiki" &&
    a.title === b.title &&
    a.version === b.version &&
    a.excerpt === b.excerpt
  );
}
