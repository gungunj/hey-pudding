import { add, day, validDates, type Source } from "@agent-runtime/memory/memory";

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

const decision =
  /^(?:项目决策|决策|决定)[：:]|^(?:我们|我|本项目|项目|团队|[\w\p{Script=Han} -]{1,32}项目).{0,24}?(?:决定(?:了)?|确定采用|最终选择|定下来用|选定).+|^(?:project decision|decision):|^(?:we|i|the team|our team) (?:have |finally )?(?:decided|chose|agreed to)\b/iu;
const preference =
  /^(?:个人偏好|偏好)[：:]|^我(?:个人|平时|通常|一般)?(?:更|比较|一直|通常|平时)?(?:偏好|喜欢|习惯|倾向于|自驾|开车|坐高铁|坐火车|坐飞机).*|^(?:preference:|i (?:usually |generally |normally |always )?(?:prefer|like|always use|drive|take the train|fly)\b)/i;
const oneOffMarker =
  /这次|这趟|本次|这周末|今次|临时|仅这次|只这一次|单次|\b(?:this time|this trip|this weekend|just this once|for this trip|this once)\b/i;
const generalMarker =
  /以后都|今后都|从现在开始|以后改|通常|平时|一般都|长期|\b(?:from now on|in general|usually|normally|always)\b/i;
export function isOneOffException(text: string): boolean {
  return oneOffMarker.test(text) && !generalMarker.test(text);
}
const event =
  /^(?:待办(?:事项)?|任务|事件|日程|提醒我|帮我记得)[：: ]*.+|^(?:我(?:要|需要|得)?|我要在)?(?:今天|明天|后天|下周[一二三四五六日天]?|周[一二三四五六日天]|\d{4}-\d\d-\d\d)(?:我)?(?:要|得|需要|有|去|开会|考试|提交|交付|完成|参加|复习|开|做|发).*|^(?:我需要(?!你)|我得|我还有一个待办).+|^(?:to-?do|task|event|appointment):|^(?:remind me to|i (?:need to|have to|have (?:a|an) (?:meeting|exam|appointment|deadline)|must|will))\b/i;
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
const instruction =
  /^(?:(?:请|帮我)?记(?:住|下)|remember(?: that)?)\s*[，,：:]?\s*/i;

function categoryOf(text: string): Category | undefined {
  if (decision.test(text)) return "decision";
  if (preference.test(text)) return "preference";
  if (openIssue.test(text) || event.test(text)) return "event";
}

// Capture only short first-person statements and explicitly labelled entries.
export function extract(
  question: string,
  source: Source,
  now = new Date(),
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): Memory[] {
  if (
    question.length > 1200 ||
    /不要记|不用记|别记|假如|举例|示例|比如|假设|如果|密码|密钥|令牌|验证码|\b(?:password|secret|token|api[ _-]?keys?|example|suppose|if|don't remember|do not remember)\b|sk-[\w-]{8,}/i.test(
      question,
    )
  )
    return [];
  const found: Memory[] = [];
  for (const clause of question.split(/[。；;\n]|\.\s+/)) {
    const raw = clause
      .trim()
      .replace(instruction, "")
      .replace(/\.$/, "")
      .trim();
    if (
      !raw ||
      raw.length > 240 ||
      /[?？]|吗$|什么|哪些|怎么办|是否|可能|(?:还没|尚未|没|未|不)决定|不想记|别保存|不要保存|不用保存|还没定|还未定|不确定|建议|\b(?:maybe|might|should|could|haven't|not yet)\b/i.test(
        raw,
      )
    )
      continue;
    const category = categoryOf(raw);
    if (!category) continue;
    if (category === "preference" && isOneOffException(raw)) continue;
    const record: Memory = {
      id: source.chat + "-" + source.step + "-" + found.length,
      category,
      text: raw,
      source,
    };
    if (category === "event" && !openIssue.test(raw)) {
      const today = day(zone, now);
      const date = raw.match(
        /\d{4}-\d\d-\d\d|今天|明天|后天|下?周[一二三四五六日天]|\b(?:today|tomorrow)\b/i,
      )?.[0];
      if (date) {
        let due = date;
        if (/今天|today/i.test(date)) due = today;
        else if (/明天|tomorrow/i.test(date)) due = add(today, 1);
        else if (date === "后天") due = add(today, 2);
        else if (date.includes("周")) {
          const weekday = (new Date(today).getUTCDay() + 6) % 7;
          const offset =
            "一二三四五六日".indexOf(date.at(-1)!.replace("天", "日")) -
            weekday;
          due = add(
            today,
            offset + (date.startsWith("下") || offset < 0 ? 7 : 0),
          );
        }
        if (!validDates(due, due, zone, now)) continue;
        const text = raw.replace(date, "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        Object.assign(record, { due, zone, text });
      }
    }
    found.push(record);
  }
  return found;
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
