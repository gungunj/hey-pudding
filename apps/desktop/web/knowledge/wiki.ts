import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { automaticWiki, retireWikiProfile, wikiEnabled } from "./wikiPolicy";
import type { Profile } from "@agent-runtime/pi/models";

export type Revision = {
  page: string;
  version: number;
  body: string;
  created: number;
};
export type Entry = {
  category?: string;
  article?: string;
  title: string;
  summary: string;
  quote: string;
  overview?: { sources: string[]; text: string };
};
export type Contribution = { source: string; model: string; entries: Entry[] };
export type Page = {
  title: string;
  key: string;
  claims: (Entry & { source: string; model: string })[];
  links: Set<string>;
  mentions: Set<string>;
  backlinks: Set<string>;
  sources: Set<string>;
  overview?: Entry["overview"];
};

export type ExportPage = {
  page: string;
  title: string;
  body: string;
};

export function formatWikiMarkdown(
  page: Page,
  files: Map<string, { name: string }>,
  revision?: Revision,
  allPages?: Map<string, Page>,
): ExportPage {
  const safeKey = page.key.replaceAll('"', '\\"');
  const lines = [
    "---",
    "managed_by: pudding",
    `page_key: "${safeKey}"`,
    `version: ${revision ? `v${revision.version}` : "ai-generated"}`,
    `sources: ${page.sources.size}`,
    "---",
    "",
    `# ${page.title}`,
    "",
  ];
  if (revision) {
    lines.push(
      `> Manual revision v${revision.version} · Maintained in Pudding`,
      "",
      revision.body.trim(),
      "",
    );
  } else {
    lines.push(
      "> AI-generated summary · Verify against the read-only sources below",
      "",
    );
    if (page.overview?.text) {
      lines.push("## Overview", "", page.overview.text.trim(), "");
    }
    for (const claim of page.claims) {
      const sourceName =
        files.get(claim.source)?.name ?? claim.source.slice(0, 8);
      lines.push(`### ${sourceName}`, "", claim.summary.trim(), "");
      if (claim.article?.trim()) {
        lines.push(claim.article.trim(), "");
      }
    }
  }
  if (page.claims.length) {
    lines.push("## Sources & Excerpts", "");
    for (const claim of page.claims) {
      const sourceName =
        files.get(claim.source)?.name ?? claim.source.slice(0, 8);
      lines.push(
        `- **${sourceName}**: ${claim.summary.trim()}`,
        `  > ${claim.quote.replaceAll("\n", "\n  > ")}`,
      );
    }
    lines.push("");
  }
  const relatedKeys = new Set([
    ...page.mentions,
    ...page.backlinks,
    ...page.links,
  ]);
  const relatedTitles = [...relatedKeys]
    .map((k) => allPages?.get(k)?.title)
    .filter((v): v is string => !!v)
    .sort((a, b) => a.localeCompare(b));
  if (relatedTitles.length) {
    lines.push("## Related", "");
    for (const title of relatedTitles) {
      lines.push(`- [[${title}]]`);
    }
    lines.push("");
  }
  return {
    page: page.key,
    title: page.title,
    body: lines.join("\n"),
  };
}

export function wikiTopics(records: Contribution[], linkSources = false) {
  const pages = new Map<string, Page>();
  for (const { source, entries, model } of records) {
    const keys = new Set<string>();
    for (const entry of entries) {
      const key = entry.title
        .normalize("NFKC")
        .toLowerCase()
        .trim()
        .replace(/\s+/g, " ");
      let page = pages.get(key);
      if (!page) {
        page = {
          title: entry.title,
          key,
          claims: [],
          links: new Set(),
          mentions: new Set(),
          backlinks: new Set(),
          sources: new Set(),
        };
        pages.set(key, page);
      }
      if (
        !page.claims.some(
          (c) =>
            c.source === source &&
            c.summary === entry.summary &&
            c.quote === entry.quote,
        )
      )
        page.claims.push({ ...entry, source, model });
      page.sources.add(source);
      keys.add(key);
    }
    if (linkSources) {
      for (const a of keys)
        for (const b of keys) if (a !== b) pages.get(a)!.links.add(b);
    }
  }
  for (const page of pages.values()) {
    page.overview = page.claims.find(
      (c) =>
        c.overview?.sources.length === page.sources.size &&
        c.overview.sources.every((id) => page.sources.has(id)),
    )?.overview;
  }
  return pages;
}

export function wikiPages(
  records: Contribution[],
  revisions = new Map<string, Revision>(),
) {
  const pages = wikiTopics(records, true);
  for (const page of pages.values()) {
    const body = [
      revisions.get(page.key)?.body,
      page.overview?.text,
      ...page.claims.flatMap((c) => [c.article, c.summary]),
    ].join("\n");
    for (const target of pages.values()) {
      if (
        target !== page &&
        target.title.length >= 2 &&
        body.includes(target.title)
      ) {
        page.mentions.add(target.key);
        target.backlinks.add(page.key);
      }
    }
  }
  return pages;
}

type WikiState = {
  records: Contribution[];
  pending: string[];
  errors: Record<string, string>;
  failed: boolean;
  last?: string;
};
export const useWiki = create<WikiState>(() => ({
  records: [],
  pending: [],
  errors: {},
  failed: false,
}));
let version = 0;
export async function refreshWiki() {
  const request = ++version;
  try {
    const records = await invoke<Contribution[]>("list_wiki");
    if (request === version) useWiki.setState({ records, failed: false });
  } catch {
    if (request === version) useWiki.setState({ failed: true });
  }
}
// Serialize ingestion so each document sees the topics from its predecessor.
let queue = Promise.resolve();
const jobs = new Map<
  string,
  { token: string; profile: Profile; cancelled: boolean; running: boolean }
>();

export function cancelWiki(id: string) {
  const job = jobs.get(id);
  if (!job || job.cancelled) return;
  job.cancelled = true;
  if (job.running)
    void invoke("cancel_wiki", { token: job.token }).catch(() => {
      job.cancelled = false;
      useWiki.setState((s) => ({ errors: { ...s.errors, [id]: "wikiError" } }));
    });
  else {
    jobs.delete(id);
    useWiki.setState((s) => ({ pending: s.pending.filter((p) => p !== id) }));
  }
}

export function retireWikiJobs(profile: Profile) {
  retireWikiProfile(profile);
  for (const [id, job] of jobs) {
    if (job.profile === profile && profile.provider !== "ollama")
      cancelWiki(id);
  }
}

export function updateWiki(
  id: string,
  profile?: Profile,
  action: "auto" | "confirmed" | "undo" = "auto",
) {
  const undo = action === "undo";
  const state = useWiki.getState();
  if (
    state.pending.includes(id) ||
    (!undo && state.records.some((r) => r.source === id)) ||
    (!undo && !wikiEnabled(profile)) ||
    (action === "auto" && !automaticWiki(profile))
  )
    return;
  useWiki.setState({
    pending: [...state.pending, id],
    errors: { ...state.errors, [id]: "" },
  });
  const job =
    !undo && profile
      ? {
          token: crypto.randomUUID(),
          profile,
          cancelled: false,
          running: false,
        }
      : undefined;
  if (job) jobs.set(id, job);
  queue = queue.then(async () => {
    if (job?.cancelled) return;
    try {
      if (undo) await invoke("undo_wiki", { id });
      else if (job) {
        job.running = true;
        await invoke("index_wiki", {
          id,
          profile,
          token: job.token,
          approvedBase:
            job.profile.provider === "ollama" ? null : job.profile.base,
        });
        jobs.delete(id);
      }
      await refreshWiki();
      useWiki.setState({ last: undo ? undefined : id });
    } catch (error) {
      if (error === "wikiCancelled") return;
      const message =
        typeof error === "string" &&
        [
          "wikiModel",
          "timedOut",
          "wikiLong",
          "wikiUnreadable",
          "sessionKeyMissing",
          "keyError",
        ].includes(error)
          ? error
          : "wikiError";
      useWiki.setState((s) => ({ errors: { ...s.errors, [id]: message } }));
    } finally {
      jobs.delete(id);
      useWiki.setState((s) => ({ pending: s.pending.filter((p) => p !== id) }));
    }
  });
  return queue;
}
