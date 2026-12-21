// Local rules for the one-event prototype. Only user messages are eligible.
export type Source = { chat: number; step: number };
export type Trip = {
  version?: number;
  outbound?: boolean;
  source: Source;
  start: string;
  end: string;
  zone: string;
  routeOpen: boolean;
  confirmed: boolean;
  askedAt?: number;
  note?: string;
};
export function day(zone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  return ["year", "month", "day"]
    .map((k) => parts.find((p) => p.type === k)!.value)
    .join("-");
}
export function add(date: string, days: number) {
  const instant = new Date(date + "T00:00:00Z");
  instant.setUTCDate(instant.getUTCDate() + days);
  return instant.toISOString().slice(0, 10);
}
export function validDates(
  start: string,
  end: string,
  zone: string,
  now = new Date(),
) {
  const valid = (v: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    Number.isFinite(Date.parse(v)) &&
    add(v, 0) === v;
  return valid(start) && valid(end) && start <= end && end >= day(zone, now);
}
export function clue(
  text: string,
  source: Source,
  now = new Date(),
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): Trip | undefined {
  if (
    !/海边|旅行|旅游|出行|去.{1,10}玩|\b(trip|travel|coast|beach|vacation)\b/i.test(
      text,
    ) ||
    /帮朋友|替朋友|不去|取消|\bfor a friend\b|\bcancel/i.test(text)
  )
    return;
  const today = day(zone, now);
  const weekday = new Date(today + "T00:00:00Z").getUTCDay();
  const weekend = /周末|weekend/i.test(text);
  const start = weekend
    ? add(
        today,
        (weekday === 0 ? 0 : 6 - weekday) +
          (/下周末|next weekend/i.test(text) ? (weekday === 0 ? 6 : 7) : 0),
      )
    : today;
  const end =
    weekend && new Date(start + "T00:00:00Z").getUTCDay() === 6
      ? add(start, 1)
      : start;
  return {
    source,
    start,
    end,
    zone,
    confirmed: false,
    routeOpen:
      /(路线|线路|行程).{0,12}(没定|未定|没想好|还没|待定|没选|不确定)|(?:haven.t|not|no|undecided).{0,24}route|route.{0,24}(undecided|open|not|unsettled)/i.test(
        text,
      ),
  };
}
export function intent(text: string, trip: Trip | undefined, now = new Date()) {
  if (!trip || trip.end < day(trip.zone, now)) return;
  if (
    /^(?:忘记|忘掉|取消|撤销)(?:这次|这趟|我的)?(?:出行|行程|旅行)[。！! ]*$|^forget (?:this|my|the) trip[.! ]*$|(?:帮|替|给)朋友(?:查|看|问|搜)|旅行取消了|取消这次旅行|不是我要去|(?:looking it up|checking|asking) for a friend|cancel (?:my|the|this) trip/i.test(
      text,
    )
  )
    return "withdraw";
  if (!trip.confirmed) return;
  if (
    /^(?:路线|线路)(?:还没定|待定|未定)[。！! ]*$|^the route is (?:still )?(?:open|undecided)[.! ]*$/i.test(
      text,
    )
  )
    return "reopened";
  if (
    /为什么.*地图|查看原话|旅行原话|why.*map|show (?:the )?original message/i.test(
      text,
    )
  )
    return "recall";
  if (/项目|代码|配色|\b(project|code|palette)\b/i.test(text)) return;
  if (
    /(?:路线|线路).{0,4}(?:已经定了|定好了|已确定)|route (?:is )?(?:settled|decided|confirmed)/i.test(
      text,
    )
  )
    return "resolved";
  if (
    /昨天.{0,15}(没定|待定|没决定|没确定|没想好|没做完|没解决|未完成|没聊完)|(?:行程|旅行|路线|出行).{0,12}(什么|哪天|日期|没定|还记得|什么时候)|(?:哪天|什么时候).{0,8}(出发|旅行|出行)|(?:还记得|什么时候).{0,8}(旅行|出行)|what.{0,24}(?:leave open|undecided|unresolved|left open|trip dates?)|when.{0,16}(?:trip|travel)/i.test(
      text,
    )
  )
    return "recall";
}

type Reply = {
  key:
    | "askDates"
    | "accepted"
    | "declined"
    | "invalidDates"
    | "withdrawn"
    | "resolved"
    | "reopened"
    | "tripPlanUpdated"
    | "recallRoute"
    | "recallTrip";
  trip?: Trip;
  source?: Source;
};

const zhNumbers: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
};
const enNumbers: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
};
const transportNotePattern =
  /自驾|开车|驾车|高铁|动车|火车|列车|飞机|航班|大巴|客车|地铁|公交|打车|骑行|步行|\b(?:drive|driving|car|train|rail|flight|fly|plane|bus|subway|metro|taxi|bike|walk)\b/i;

function parseCount(raw: string): number | undefined {
  if (/^\d+$/.test(raw)) return Number(raw);
  const lower = raw.toLowerCase();
  return zhNumbers[raw] ?? enNumbers[lower];
}

export function parseRelativeShift(text: string): number | undefined {
  const zhMatch = text.match(
    /(推迟|延后|往后推|顺延|改晚|提前|往前推)\s*(?:了)?\s*([一二两三四五六七]|\d+)\s*(?:个)?(周|星期|礼拜|天|日)/,
  );
  if (zhMatch) {
    const count = parseCount(zhMatch[2]);
    if (!count || count > 365) return;
    const sign = /提前|往前推/.test(zhMatch[1]) ? -1 : 1;
    const unit = /周|星期|礼拜/.test(zhMatch[3]) ? 7 : 1;
    return sign * count * unit;
  }
  const enMatch = text.match(
    /\b(postpone|delay|push back|move back|move up|bring forward)\b.{0,24}?\b(a|an|one|two|three|four|five|six|seven|\d+)\s*(weeks?|days?)\b/i,
  );
  if (enMatch) {
    const count = parseCount(enMatch[2]);
    if (!count || count > 365) return;
    const sign = /move up|bring forward/i.test(enMatch[1]) ? -1 : 1;
    const unit = /^week/i.test(enMatch[3]) ? 7 : 1;
    return sign * count * unit;
  }
}

const oneOffTripMarker =
  /这次|这趟|本次|这周末|今次|临时|仅这次|只这一次|单次|\b(?:this time|this trip|this weekend|just this once|for this trip|this once)\b/i;
const generalTripMarker =
  /以后都|今后都|从现在开始|以后改|通常|平时|一般都|长期|\b(?:from now on|in general|usually|normally|always)\b/i;

function mergeTripNote(existing: string | undefined, next: string): string {
  const clean = next.trim();
  if (!existing) return clean.slice(0, 240);
  if (existing.toLowerCase().includes(clean.toLowerCase())) return existing;
  const parts = existing
    .split(" · ")
    .map((p) => p.trim())
    .filter(Boolean);
  const nextIsTransport = transportNotePattern.test(clean);
  const kept = nextIsTransport
    ? parts.filter((p) => !transportNotePattern.test(p))
    : parts;
  return [...kept, clean].join(" · ").slice(0, 240);
}

function range(text: string, zone: string, now: Date) {
  const dates = [...text.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)].map((m) => m[0]);
  const chinese = text.match(
    /(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]?(?:到|至|[-~])(?:(\d{1,2})月)?(\d{1,2})[日号]?/,
  );
  if (chinese) {
    const [
      ,
      year = day(zone, now).slice(0, 4),
      month,
      first,
      lastMonth = month,
      last,
    ] = chinese;
    const iso = (m: string, d: string) =>
      [year, m.padStart(2, "0"), d.padStart(2, "0")].join("-");
    return [iso(month, first), iso(lastMonth, last)];
  }
  return dates;
}

// Consent belongs to the question in this chat, never to a generic yes elsewhere.
export function conversation(
  text: string,
  source: Source,
  trip?: Trip,
  now = new Date(),
): Reply | undefined {
  if (trip && trip.end < day(trip.zone, now)) trip = undefined;
  const action = intent(text, trip, now);
  if (action === "withdraw") return { key: "withdrawn" };
  if (trip?.confirmed) {
    if (
      /^(?:把)?(?:这次|我的)?(?:行程|旅行|出行)(?:日期)?改(?:到|成|为)|^(?:move|change) (?:my|the|this) trip to /i.test(
        text,
      )
    ) {
      if (/下周末|next weekend/i.test(text)) {
        const weekend = new Date(trip.end + "T00:00:00Z").getUTCDay();
        const delta = weekend === 0 ? 6 : weekend === 6 ? 7 : 6 - weekend;
        const nextStart = add(trip.start, delta < 1 ? delta + 7 : delta);
        const nextEnd = add(trip.end, delta < 1 ? delta + 7 : delta);
        if (!validDates(nextStart, nextEnd, trip.zone, now))
          return { key: "invalidDates", trip };
        return { key: "accepted", trip: { ...trip, start: nextStart, end: nextEnd } };
      }
      const [start, end] = range(text, trip.zone, now);
      if (!validDates(start, end, trip.zone, now))
        return { key: "invalidDates", trip };
      return { key: "accepted", trip: { ...trip, start, end } };
    }
    const shift = parseRelativeShift(text);
    if (shift !== undefined && /行程|旅行|出行|\b(?:trip|travel)\b/i.test(text)) {
      const nextStart = add(trip.start, shift);
      const nextEnd = add(trip.end, shift);
      if (!validDates(nextStart, nextEnd, trip.zone, now))
        return { key: "invalidDates", trip };
      return { key: "accepted", trip: { ...trip, start: nextStart, end: nextEnd } };
    }
    if (
      !action &&
      oneOffTripMarker.test(text) &&
      !generalTripMarker.test(text) &&
      text.length <= 160 &&
      !/[?？]|不要记|不用记|别记|帮朋友|取消|\b(?:for a friend|cancel|don't remember)\b/i.test(
        text,
      )
    ) {
      const note = mergeTripNote(trip.note, text);
      return { key: "tripPlanUpdated", trip: { ...trip, note } };
    }
    if (action === "recall")
      return {
        key: trip.routeOpen ? "recallRoute" : "recallTrip",
        trip,
        source: trip.source,
      };
    if (action === "resolved" || action === "reopened")
      return {
        key: action,
        trip: { ...trip, routeOpen: action === "reopened" },
      };
    return;
  }
  if (
    trip?.askedAt !== undefined &&
    trip.source.chat === source.chat &&
    trip.askedAt + 1 === source.step
  ) {
    const [start, end] = range(text, trip.zone, now);
    if (
      start &&
      end &&
      validDates(start, end, trip.zone, now) &&
      !/[?？]/.test(text)
    ) {
      return {
        key: "askDates",
        trip: { ...trip, start, end, askedAt: source.step },
      };
    }
    if (
      /^(?:不了|不用了?|算了|不记了?|先不记了?|别记了?|不要|no|not now|no thanks)[。！.! ]*$/i.test(
        text,
      )
    )
      return { key: "declined" };
    if (
      /^(?:对[，, ]*)?(?:对|是的?|好[的呀啊]?|可以|没错|记住吧?|帮我记(?:住|着|下)(?:吧|来)?|yes(?: please)?|sure|remember it)[。！.! ]*$/i.test(
        text,
      ) ||
      (/^(?:对[，, ]*)?周六去[，, ]*周日(?:回|回来)[。！! ]*$/.test(text) &&
        new Date(trip.start).getUTCDay() === 6 &&
        add(trip.start, 1) === trip.end)
    ) {
      return { key: "accepted", trip: { ...trip, confirmed: true } };
    }
  }
  // Don't turn travel questions, recommendations or passing mentions into a review.
  if (
    text.length > 120 ||
    /[?？]|推荐|攻略|怎么|帮我|请帮|列出|写一|规划|安排|设计|有哪些|给我|建议|不要记|不用记|别记|\b(suggest|recommend|how|what|where|help|please plan|can you|don't|do not)\b/i.test(
      text,
    )
  )
    return;
  if (
    !/周末|weekend|记(?:住|下)|remember/i.test(text) ||
    !/想去|要去|打算|准备|计划|去海边|记住|记下|\b(going|planning|trip|remember|traveling|want to go)\b/i.test(
      text,
    )
  )
    return;
  const proposal = clue(text, source, now);
  if (!proposal) return;
  const [start, end] = range(text, proposal.zone, now);
  if (start && end && validDates(start, end, proposal.zone, now))
    Object.assign(proposal, { start, end });
  else if (start || !/(?:周末|weekend)/i.test(text)) return;
  return { key: "askDates", trip: { ...proposal, askedAt: source.step } };
}

export function tripId(source: Source): string {
  return `trip:${source.chat}:${source.step}`;
}

export function spaceLabel(
  scope: { id: string; label: string },
  t: (key: string) => string,
): string {
  if (scope.id === "personal" && scope.label === "Personal")
    return t("personalSpace");
  if (scope.id === "global" && scope.label === "Global")
    return t("globalSpace");
  return scope.label;
}
