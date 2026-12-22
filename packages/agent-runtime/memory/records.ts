import { add, day, type Source } from "@agent-runtime/memory/memory";

export type Category = "decision" | "event" | "preference";
export type Memory = {
  id: string;
  category: Category;
  text: string;
  source?: Source;
  version?: number;
  personal?: boolean;
  outbound?: boolean;
  due?: string;
  zone?: string;
};

const openIssue =
  /^(?:待确认|未决问题|待定事项|open (?:issue|question)|pending decision)\s*[:：]\s*.+/i;
const asksOpen =
  /未决|待确认|待定|悬而未决|还没定|尚未确定|\b(?:open (?:issues?|questions?)|unresolved|undecided|pending decisions?)\b/i;
export function needsEvidence(q: string) {
  return (
    asksOpen.test(q) ||
    /为什么|为何|原因|依据|冲突|矛盾|\b(?:why|rationale|reasons?|conflicts?)\b/i.test(
      q,
    )
  );
}

export function projectName(q: string) {
  const name = q.match(
    /([a-z][a-z0-9_-]+)\s*项目|\bproject\s+([a-z][a-z0-9_-]+)|\b([a-z][a-z0-9_-]+)\s+project\b/i,
  );
  const project =
    name?.slice(1).find(Boolean) ??
    q.match(/(?:关于|我们在|我们|^)([\p{Script=Han}]{2,10})项目/u)?.[1];
  if (
    project &&
    ![
      "这个",
      "我们",
      "之前",
      "我的",
      "我们在",
      "the",
      "our",
      "this",
      "my",
      "for",
      "is",
      "was",
      "did",
      "has",
      "decision",
    ].includes(project)
  )
    return project;
}
// Carry only an explicit project name into a generic follow-up search.
// The user's actual message and model history remain unchanged.
export function lookupQuestion(question: string, previous?: string) {
  if (
    !previous ||
    !/^(?:那|那么|所以)?(?:之前为什么这么决定|为什么(?:这么决定)?|还有哪些未决问题|有哪些待确认事项|why(?: did we decide that)?|what (?:questions|issues) remain open|what open issues remain)[?？。!！ ]*$/i.test(
      question,
    )
  )
    return question;
  const project = projectName(previous.normalize("NFKC").toLowerCase());
  if (!project) return question;
  return /[\p{Script=Han}]/u.test(question)
    ? project + "项目" + question
    : "Project " + project + " " + question;
}
export function describe(m: Memory) {
  return m.due ? m.text + " · " + m.due + " (" + m.zone + ")" : m.text;
}

export function memoryQuery(q: string): Category | "all" | undefined {
  if (
    !/[?？]|为什么|为何|什么|哪些|几个|哪天|还记得|告诉我|列出|回顾|查看|什么时候|\b(?:what|when|why|list|show|recall|which)\b/i.test(
      q,
    )
  )
    return;
  if (asksOpen.test(q)) return "event";
  if (
    /偏好|我喜欢|我更喜欢|我习惯|我偏爱|\b(?:preferences?|i (?:prefer|like))\b/i.test(
      q,
    )
  )
    return "preference";
  if (
    /决策|决定|项目(?:那)?为什么|当初|选了|选型|(?:为什么|为何).{0,16}(?:选|用)|\b(?:decisions?|decide[d]?|choose|chose)\b/i.test(
      q,
    )
  )
    return "decision";
  if (
    /待办|任务|事件|日程|要做|要办|安排|要干|没做完|未完成|\b(?:tasks?|to-?dos?|events?|due|need to do)\b/i.test(
      q,
    )
  )
    return "event";
  if (
    /记住了什么|记得什么|我的记忆|\b(?:my memories|remember about me)\b/i.test(
      q,
    )
  )
    return "all";
}

export function matchMemories(
  question: string,
  records: Memory[],
  local = false,
) {
  if (!records.length || question.length > 2000) return [];
  const category = memoryQuery(question);
  if (local && !category) return [];
  const q = question.normalize("NFKC").toLowerCase();
  const date =
    category === "event"
      ? q.match(/今天|明天|后天|\btoday\b|\btomorrow\b|\d{4}-\d\d-\d\d/)?.[0]
      : undefined;
  const terms = [...new Set(q.match(/[a-z0-9]{2,}/g) ?? [])];
  const words = terms.filter(
    (v) =>
      v.length > 1 &&
      !/^(what|my|we|the|how|when|where|can|for|our|you|did|are|why|do|to|is|about|please|with|this|that|list|show|me|project|use|have|which|and|of|in|on|was|it|an|as|be|by|from|should|could|would|like|prefer|decided?|choose|chose|need|tasks?|events?|preferences?|decisions?|memories|remember|todos?|due|open|recall|still|pending|issues?|questions?|unresolved|undecided|any|all|today|tomorrow|left|made|make|previously|before)$/.test(
        v,
      ),
  );
  // Strip category phrases before splitting Han text so “我喜欢” alone
  // cannot pull an unrelated preference into a model request.
  const topic = q.replace(
    /我们|什么|哪些|我的|还有|项目|决定|决策|我更?喜欢|喜欢|偏好|待办|任务|事件|今天|明天|昨天|怎么|如何|使用|采用|是否|记得|需要|个人|这个|帮我|之前|当初|已经|为什么|关于|请问|选了|选型|要做|安排|日程|列出|记忆|原来|告诉我|有没有|未完成|还没|做了|查看|回顾/g,
    " ",
  );
  const names = words.filter((w) => /^[a-z]/.test(w));
  const pairs = [
    ...new Set(
      Array.from(topic.matchAll(/(?=(\p{Script=Han}{2}))/gu), (m) => m[1]),
    ),
  ];
  const project = projectName(q);
  const unresolved = asksOpen.test(q);
  const scored = records
    .filter(
      (m) =>
        !unresolved ||
        openIssue.test(m.text) ||
        /待确认|待定|未决|unresolved/i.test(m.text),
    )
    .filter((m) => !category || category === "all" || category === m.category)
    .filter((m) => {
      if (!date) return true;
      if (!m.zone || !m.due) return false;
      if (date.includes("-")) return m.due === date;
      const offset = date === "后天" ? 2 : /明天|tomorrow/.test(date) ? 1 : 0;
      return m.due === add(day(m.zone), offset);
    })
    .map((m) => {
      const text = m.text.normalize("NFKC").toLowerCase();
      const tokens = new Set(text.match(/[a-z0-9]+/g));
      const named = names.some((w) => tokens.has(w));
      const score =
        words.filter((w) => tokens.has(w)).length +
        pairs.filter((w) => text.includes(w)).length;
      const inProject =
        !project ||
        (/^[a-z]/.test(project)
          ? text.split(/[^a-z0-9_-]+/).includes(project)
          : text.includes(project));
      return { m, score, named, inProject };
    })
    .filter(
      (x) =>
        x.inProject &&
        (!names.length || x.named) &&
        (local || x.named || x.score >= 2 || (category && x.score > 0)),
    )
    .sort((a, b) => b.score - a.score);
  return scored.filter((x) => x.score === scored[0]?.score).map((x) => x.m);
}
