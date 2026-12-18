import { projectName } from "@agent-runtime/memory/records";
import { confirmedTrip, type WikiRef } from "@agent-runtime/context/references";
import type { Turn } from "@desktop/chat/session";
import type { Trip } from "@agent-runtime/memory/memory";
import {
  wikiTopics,
  type Contribution,
  type Revision,
} from "@desktop/knowledge/wiki";

const normalize = (s: string) =>
  s.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
const common = new Set(
  "the and this that tell what when where how why about with for have please does are can could you would from into want should your need 帮我 请问 怎么 如何 什么 时候 一个 这个 那个 哪些 可以 需要 介绍 一下 关于 还有 有没有 是否 多少 告诉 详细 资料 文档 知识 根据".split(
    " ",
  ),
);
function terms(text: string) {
  const words = new Set<string>();
  for (const [word] of text.matchAll(
    /\p{Script=Han}+|[\p{Script=Latin}\d]+/gu,
  )) {
    if (/\p{Script=Han}/u.test(word)) {
      for (let i = 0; i < word.length - 1; i++) words.add(word.slice(i, i + 2));
    } else if (word.length >= 3) words.add(word);
  }
  return [...words].filter((word) => !common.has(word)).slice(0, 48);
}
function contains(text: string, term: string) {
  if (!/^[a-z\d ]+$/.test(term)) return text.includes(term);
  return new RegExp("\\b" + term + "\\b").test(text);
}
const followUp =
  /^(?:那(?:么|个|这|它|具体|怎么|需要|如果|要|有)|这个|那个|它|该|还有呢|继续|具体|再说|第二|what about|and |how about|continue)|\b(?:it|that|those|them|there)\b|(?:步骤|日期|费用|时间|流程|再详细一点)呢?[？?。!！]*$/i;
export function queryFor(question: string, previous?: Turn) {
  const q = normalize(question.slice(0, 16000));
  const follow = q.length <= 80 && followUp.test(q);
  return { q, prior: follow ? previous?.references : undefined };
}
export function tripMatch(query: ReturnType<typeof queryFor>, trip?: Trip) {
  if (/取消|不去|朋友的|别人的|for a friend|cancel/i.test(query.q)) return;
  const related =
    /行程|旅行|出行|旅游|出发|海边|旅途|旅程|行李|返程|\b(trip|travel|vacation|itinerary|packing|departure|beach)\b/i.test(
      query.q,
    );
  if (
    related ||
    (query.prior?.some((r) => r.kind === "trip") &&
      /日期|几天|安排|哪天|时间|路线|交通|date|day|plan|route|when/.test(
        query.q,
      ))
  )
    return confirmedTrip(trip);
}
function passage(body: string, words: string[], limit: number) {
  let offset = 0,
    high = 0;
  for (let i = 0; i < body.length; i += Math.floor(limit / 2)) {
    const section = normalize(body.slice(i, i + limit));
    const hits = words.filter((w) => contains(section, w)).length;
    if (hits > high) {
      high = hits;
      offset = i;
    }
    if (high === words.length) break;
  }
  if (offset && /[\udc00-\udfff]/.test(body[offset])) offset--;
  const segment = Array.from(body.slice(offset, offset + limit * 2))
    .slice(0, limit)
    .join("");
  return (
    (offset ? "…" : "") +
    segment +
    (offset + segment.length < body.length ? "…" : "")
  );
}

export function rankWiki(
  query: ReturnType<typeof queryFor>,
  records: Contribution[],
  edits: Revision[],
): WikiRef[] {
  const { q, prior } = query;
  const words = terms(q);
  const revisions = new Map(edits.map((edit) => [edit.page, edit]));
  const pages = [...wikiTopics(records).values()];
  const frequency = new Map<string, number>();
  const scope = projectName(q);
  const candidates = pages.map((page) => {
    const edit = revisions.get(page.key);
    // Rank individual contributions. A quote may corroborate a hit locally,
    // but only the summary/article or the latest edit can enter context.
    const parts = edit
      ? [{ body: edit.body, quote: "", source: undefined }]
      : page.claims.map((c) => ({
          body: [c.summary, c.article].filter(Boolean).join("\n"),
          quote: c.quote,
          source: c.source,
        }));
    const titleHits = words.filter((w) => contains(page.key, w));
    const chunks = parts
      .filter((p) => p.body.trim())
      .map((part) => {
        const body = normalize(part.body);
        const hits = words.filter((w) => contains(body, w));
        const quote = normalize(part.quote);
        return {
          ...part,
          hits,
          evidence: hits.filter((w) => contains(quote, w)),
          scoped: !scope || contains(page.key, scope) || contains(body, scope),
        };
      });
    for (const w of new Set([...titleHits, ...chunks.flatMap((c) => c.hits)]))
      frequency.set(w, (frequency.get(w) ?? 0) + 1);
    return { page, edit, titleHits, chunks };
  });
  const weight = (hits: string[]) =>
    hits.reduce(
      (sum, w) =>
        sum + 1 + Math.log((pages.length + 1) / (1 + (frequency.get(w) ?? 0))),
      0,
    );
  const ranked = candidates
    .flatMap(({ page, edit, titleHits, chunks }) => {
      const exact =
        page.key.length >= 2 && !common.has(page.key) && contains(q, page.key);
      const previous = prior?.some(
        (r) => r.kind === "wiki" && r.title === page.title,
      );
      const parts = chunks
        .filter((c) => c.scoped)
        .map((c) => {
          const diverse = new Set([...titleHits, ...c.hits]).size;
          const relevant =
            exact || !!scope || diverse >= (titleHits.length ? 2 : 3);
          const score = relevant
            ? (exact ? 100 : 0) +
              Math.min(
                75,
                weight(titleHits) * 8 +
                  weight(c.hits) * 3 +
                  weight(c.evidence) * 2,
              ) +
              (previous ? 4 : 0)
            : previous
              ? 1
              : 0;
          return { ...c, score };
        })
        .filter((c) => c.score)
        .sort((a, b) => b.score - a.score);
      return parts.length
        ? [
            {
              title: page.title,
              version: edit?.version ?? null,
              score: parts[0].score,
              parts,
            },
          ]
        : [];
    })
    .sort((a, b) => b.score - a.score);
  const best = ranked
    .filter((r) =>
      r.score === 1
        ? ranked[0].score === 1
        : r.score >= Math.min(80, ranked[0].score * 0.55),
    )
    .slice(0, 2);
  return best.map(({ title, version, parts }) => {
    const selected = parts
      .filter(
        (c) =>
          c === parts[0] || (c.hits.length && c.score >= parts[0].score * 0.6),
      )
      .slice(0, 2);
    const limit = Math.floor(1320 / best.length / selected.length);
    const sources = [
      ...new Set(selected.flatMap((c) => (c.source ? [c.source] : []))),
    ];
    return {
      kind: "wiki",
      title,
      version,
      sources,
      excerpt: selected.map((c) => passage(c.body, c.hits, limit)).join("\n\n"),
    };
  });
}
export function skipLookup(question: string) {
  return (
    /^(hi|hello|hey|thanks|thank you|ok|你好|谢谢|好的|嗯|好|再见)[！!。,.，？? ]*$/i.test(
      question,
    ) ||
    /(?:不要|不用|别)(?:使用|引用|查找|检索|查看|参考)?(?:我的)?(?:记忆|知识库|wiki|资料)|without (?:memory|wiki|references)/i.test(
      question,
    )
  );
}
