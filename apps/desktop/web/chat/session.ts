import { create } from "zustand";
import {
  conversation,
  tripId,
  day,
  validDates,
  type Source,
  type Trip,
} from "@agent-runtime/memory/memory";
import {
  extract,
  describe,
  matchMemories,
  lookupQuestion,
  type Memory,
} from "@agent-runtime/memory/records";
import { en, zh } from "../shared/i18n";

export function fixture(text: string) {
  const copy = /\p{Script=Han}/u.test(text) ? zh : en;
  if (/海边|旅行|出行|\b(trip|coast|travel|beach)\b/i.test(text))
    return copy.travel;
  if (/配色|颜色|\b(colou?rs?|palette)\b/i.test(text)) return copy.color;
  if (/^(你好|嗨|hello\b|hi\b)/i.test(text)) return copy.hello;
  return copy.reply;
}

export type TurnSentRef =
  | {
      kind: "memory";
      id: string;
      scopeId: string;
      category: string;
      version: number;
    }
  | {
      kind: "trip";
      id: string;
      scopeId: string;
      version: number;
    }
  | {
      kind: "wiki";
      title: string;
      version: number | null;
      sources?: string[];
    };

export type TurnLocalMemoryRef = {
  id: string;
  scopeId: string;
  category: string;
  version?: number;
};

export type TurnContextMeta = {
  tripChangeId?: string;
  sent?: TurnSentRef[];
  localBasis?: {
    memories?: TurnLocalMemoryRef[];
    trip?: { id: string; scopeId: string; version?: number };
    source?: Source;
  };
  localRelated?: TurnLocalMemoryRef[];
};

export type Turn = {
  extractionId?: string;
  noRecord?: boolean;
  source?: Source;
  memoryIds?: string[];
  context?: TurnContextMeta;
  local?: boolean;
  created?: number;
  question: string;
  answer: string;
  model?: string;
  lookupFailed?: boolean;
  references?: (
    | { kind: "trip" }
    | {
        kind: "wiki";
        title: string;
        version: number | null;
        sources?: string[];
      }
  )[];
};
export type Chat = { scope?: string; id: number; draft: string; turns: Turn[] };
export const chatTitle = (chat: Chat) => chat.turns[0]?.question || chat.draft;

type Session = {
  chats: Chat[];
  selected: number;
  nextId: number;
  trip?: Trip;
  memories: Memory[];
  forget: (id: string) => void;
  moveEvent: (id: string, due: string) => boolean;
  expire: () => void;
  reschedule: (start: string, end: string) => boolean;
  forgetTrip: () => void;
  remove: (id: number) => void;
  respondLocally: (
    skipLocalRecall?: boolean,
    candidates?: Memory[],
    noRecord?: boolean,
  ) => boolean;
  select: (id: number) => void;
  start: (scope?: string) => void;
  edit: (draft: string) => void;
  send: (noRecord?: boolean) => void;
  complete: (id: number, turn: Turn, change?: { trip?: Trip }) => void;
};
export function scopeOf(state: { chats: Chat[]; selected: number }) {
  return state.chats.find((c) => c.id === state.selected)?.scope ?? "personal";
}
const blank = (id: number, scope = "personal"): Chat => ({
  id,
  scope,
  draft: "",
  turns: [],
});
export const useSession = create<Session>((set, get) => ({
  chats: [blank(0)],
  selected: 0,
  nextId: 1,
  memories: [],
  forget: (id) =>
    set((s) => ({ memories: s.memories.filter((m) => m.id !== id) })),
  moveEvent: (id, due) => {
    const { memories } = get();
    const event = memories.find((m) => m.id === id && m.category === "event");
    const zone =
      event?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!event || !validDates(due, due, zone)) return false;
    set({
      memories: memories.map((m) =>
        m === event ? { ...event, due, zone } : m,
      ),
    });
    return true;
  },
  expire: () => {
    const { trip } = get();
    if (trip && trip.end < day(trip.zone)) set({ trip: undefined });
  },
  reschedule: (start, end) => {
    const { trip } = get();
    if (!trip?.confirmed || !validDates(start, end, trip.zone)) return false;
    set({ trip: { ...trip, start, end } });
    return true;
  },
  forgetTrip: () => set({ trip: undefined }),
  remove: (id) =>
    set((s) => {
      const remaining = s.chats.filter((c) => c.id !== id);
      const scope = scopeOf(s);
      const fallback = remaining.find((c) => (c.scope ?? "personal") === scope);
      return {
        chats: fallback ? remaining : [blank(s.nextId, scope), ...remaining],
        nextId: fallback ? s.nextId : s.nextId + 1,
        selected: s.selected === id ? (fallback?.id ?? s.nextId) : s.selected,
        memories: s.memories.filter((m) => m.source?.chat !== id),
        trip: s.trip?.source.chat === id ? undefined : s.trip,
      };
    }),
  respondLocally: (skipLocalRecall = false, candidates, noRecord = false) => {
    const { trip, selected, chats, complete } = get();
    const chat = chats.find((c) => c.id === selected)!;
    const question = chat.draft.trim();
    const matches = skipLocalRecall
      ? []
      : matchMemories(
          lookupQuestion(question, chat.turns.at(-1)?.question),
          candidates ?? get().memories,
          true,
        ).slice(0, 5);
    if (matches.length) {
      const scopeId = scopeOf({ chats, selected });
      complete(selected, {
        question,
        local: true,
        ...(noRecord ? { noRecord: true } : {}),
        memoryIds: matches.map((m) => m.id),
        context: {
          localBasis: {
            memories: matches.map((m) => ({
              id: m.id,
              scopeId: m.personal ? "personal" : scopeId,
              category: m.category,
              ...(m.version ? { version: m.version } : {}),
            })),
          },
        },
        answer: matches
          .map(
            (m) => "- " + describe(m).replace(/([\\`*_{}[\]()<>#|])/g, "\\$1"),
          )
          .join("\n"),
      });
      return true;
    }
    const reply = conversation(
      question,
      { chat: selected, step: chat.turns.length },
      trip,
    );
    if (
      !reply ||
      (skipLocalRecall &&
        (reply.key === "recallRoute" || reply.key === "recallTrip")) ||
      (noRecord && reply.key !== "recallRoute" && reply.key !== "recallTrip")
    )
      return false;
    const chinese = /\p{Script=Han}/u.test(question);
    const copy = chinese ? zh : en;
    let answer: string = copy[reply.key];
    if (reply.trip && answer.includes("{{dates}}")) {
      const { start, end, zone } = reply.trip;
      const dates = new Intl.DateTimeFormat(chinese ? "zh-CN" : "en", {
        dateStyle: "medium",
        timeZone: "UTC",
      }).formatRange(new Date(start), new Date(end));
      answer = answer.replace("{{dates}}", dates).replace("{{zone}}", zone);
    }
    if (reply.trip && answer.includes("{{note}}")) {
      answer = answer.replace("{{note}}", reply.trip.note ?? "");
    }
    if (
      (reply.key === "recallRoute" || reply.key === "recallTrip") &&
      reply.trip?.note
    ) {
      answer =
        answer + "\n" + copy.tripPlanLine.replace("{{note}}", reply.trip.note);
    }
    const scopeId = scopeOf({ chats, selected });
    const tripBasis =
      (reply.key === "recallRoute" || reply.key === "recallTrip") && trip
        ? {
            id: `trip:${trip.source.chat}:${trip.source.step}`,
            scopeId,
            ...(trip.version ? { version: trip.version } : {}),
          }
        : undefined;
    complete(
      selected,
      {
        question,
        answer,
        local: true,
        ...(noRecord ? { noRecord: true } : {}),
        source: reply.source,
        context: {
          ...(!noRecord && reply.trip && reply.trip !== trip
            ? { tripChangeId: tripId(reply.trip.source) }
            : {}),
          localBasis: {
            ...(tripBasis ? { trip: tripBasis } : {}),
            ...(reply.source ? { source: reply.source } : {}),
          },
        },
      },
      noRecord ? undefined : { trip: reply.trip },
    );
    return true;
  },
  select: (selected) =>
    set((s) =>
      scopeOf(s) === scopeOf({ chats: s.chats, selected })
        ? { selected }
        : { selected, trip: undefined, memories: [] },
    ),
  start: (scope = scopeOf(get())) => {
    const { chats, nextId } = get();
    const empty = chats.find(
      (c) => (c.scope ?? "personal") === scope && !c.turns.length && !c.draft,
    );
    if (empty) get().select(empty.id);
    else
      set({
        chats: [blank(nextId, scope), ...chats],
        ...(scope !== scopeOf(get()) ? { trip: undefined, memories: [] } : {}),
        selected: nextId,
        nextId: nextId + 1,
      });
  },
  edit: (draft) =>
    set((s) => ({
      chats: s.chats.map((c) => (c.id === s.selected ? { ...c, draft } : c)),
    })),
  send: (noRecord = false) => {
    const { selected, chats } = get();
    const current = chats.find((c) => c.id === selected)!;
    const question = current.draft.trim();
    if (!question) return;
    get().complete(selected, {
      question,
      answer: fixture(question),
      ...(noRecord ? { noRecord: true } : {}),
    });
  },
  complete: (id, turn, change) =>
    set((s) => {
      const chat = s.chats.find((c) => c.id === id);
      if (!chat) return s;
      const created = Date.now();
      const otherScope = (chat.scope ?? "personal") !== scopeOf(s);
      const trip =
        otherScope || turn.noRecord
          ? s.trip
          : change
            ? change.trip
            : s.trip?.confirmed
              ? s.trip
              : undefined;
      const additions =
        turn.local || turn.noRecord || otherScope
          ? []
          : extract(turn.question, { chat: id, step: chat.turns.length });
      const memories = [...s.memories];
      for (const entry of additions) {
        if (
          !memories.some(
            (m) =>
              m.category === entry.category &&
              !m.version &&
              describe(m) === describe(entry),
          )
        )
          memories.unshift(entry);
      }
      const updated = {
        ...chat,
        draft: chat.draft.trim() === turn.question ? "" : chat.draft,
        turns: [...chat.turns, { ...turn, created }],
      };
      return {
        trip,
        memories,
        chats: [updated, ...s.chats.filter((c) => c.id !== id)],
      };
    }),
}));
