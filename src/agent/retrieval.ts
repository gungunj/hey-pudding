import { confirmedTrip, type WikiRef } from "./references";
import type { Turn } from "../chat/session";
import type { Trip } from "../memory/memory";
import { wikiTopics, type Contribution, type Revision } from "../knowledge/wiki";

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
export function rankWiki(
  query: ReturnType<typeof queryFor>,
  records: Contribution[],
  edits: Revision[],
): WikiRef[] {
  const { q, prior } = query;
  const words = terms(q);
  const revisions = new Map(edits.map((edit) => [edit.page, edit]));
  const matches: {
    score: number;
    title: string;
    version: number | null;
    body: string;
    bodyHits: string[];
  }[] = [];
  for (const page of wikiTopics(records).values()) {
    const title = page.key;
    const edited = revisions.get(title);
    const body =
      edited?.body ??
      [
        page.overview?.text,
        ...page.claims.flatMap((c) => [c.summary, c.article]),
      ]
        .filter(Boolean)
        .join("\n");
    const normalized = normalize(body);
    const exact = title.length >= 2 && !common.has(title) && contains(q, title);
    const titleHits = words.filter((w) => contains(title, w));
    const bodyHits = words.filter((w) => contains(normalized, w));
    const previous = prior?.some(
      (r) => r.kind === "wiki" && r.title === page.title,
    );
    // Only explicit titles or independent matching terms can introduce a new topic.
    const score = exact
      ? 100 + Math.min(20, title.length)
      : titleHits.length >= 2 ||
          (titleHits.length && bodyHits.some((w) => !titleHits.includes(w))) ||
          bodyHits.length >= 3
        ? Math.min(75, titleHits.length * 10 + bodyHits.length * 3)
        : previous
          ? 1
          : 0;
    if (score && body.trim())
      matches.push({
        score,
        title: page.title,
        version: edited?.version ?? null,
        body,
        bodyHits,
      });
  }
  matches.sort((a, b) => b.score - a.score);
  const best = matches
    .filter((m) =>
      m.score === 1
        ? matches[0]?.score === 1
        : m.score >= Math.min(80, matches[0].score * 0.6),
    )
    .slice(0, 2);
  return best.map(({ title, version, body, bodyHits }) => {
    const limit = best.length === 1 ? 1350 : 660;
    // Prefer the passage containing the most query terms, even in long edited pages.
    let offset = 0,
      high = 0;
    for (let i = 0; i < body.length; i += Math.floor(limit / 2)) {
      const section = normalize(body.slice(i, i + limit));
      const hits = bodyHits.filter((w) => contains(section, w)).length;
      if (hits > high) {
        high = hits;
        offset = i;
      }
      if (high === bodyHits.length) break;
    }
    if (offset && /[\udc00-\udfff]/.test(body[offset])) offset--;
    const segment = Array.from(body.slice(offset, offset + limit * 2 + 2))
      .slice(0, limit)
      .join("");
    return {
      kind: "wiki",
      title,
      version,
      excerpt:
        (offset ? "…" : "") +
        segment +
        (offset + segment.length < body.length ? "…" : ""),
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
