import { create } from "zustand";
import {
  conversation,
  day,
  validDates,
  type Source,
  type Trip,
} from "../memory/memory";
import { en, zh } from "../shared/i18n";

export function fixture(text: string) {
  const copy = /\p{Script=Han}/u.test(text) ? zh : en;
  if (/海边|旅行|出行|\b(trip|coast|travel|beach)\b/i.test(text))
    return copy.travel;
  if (/配色|颜色|\b(colou?rs?|palette)\b/i.test(text)) return copy.color;
  if (/^(你好|嗨|hello\b|hi\b)/i.test(text)) return copy.hello;
  return copy.reply;
}

export type Turn = {
  source?: Source;
  local?: boolean;
  created?: number;
  question: string;
  answer: string;
  model?: string;
  lookupFailed?: boolean;
  references?: (
    { kind: "trip" } | { kind: "wiki"; title: string; version: number | null }
  )[];
};
export type Chat = { id: number; draft: string; turns: Turn[] };
export const chatTitle = (chat: Chat) => chat.turns[0]?.question || chat.draft;

type Session = {
  chats: Chat[];
  selected: number;
  nextId: number;
  trip?: Trip;
  expire: () => void;
  reschedule: (start: string, end: string) => boolean;
  forgetTrip: () => void;
  remove: (id: number) => void;
  respondLocally: (skipLocalRecall?: boolean) => boolean;
  select: (id: number) => void;
  start: () => void;
  edit: (draft: string) => void;
  send: () => void;
  complete: (id: number, turn: Turn, change?: { trip?: Trip }) => void;
};
const blank = (id: number): Chat => ({ id, draft: "", turns: [] });
export const useSession = create<Session>((set, get) => ({
  chats: [blank(0)],
  selected: 0,
  nextId: 1,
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
      const chats = remaining.length ? remaining : [blank(s.nextId)];
      return {
        chats,
        nextId: remaining.length ? s.nextId : s.nextId + 1,
        selected: s.selected === id ? chats[0].id : s.selected,
        trip: s.trip?.source.chat === id ? undefined : s.trip,
      };
    }),
  respondLocally: (skipLocalRecall = false) => {
    const { trip, selected, chats, complete } = get();
    const chat = chats.find((c) => c.id === selected)!;
    const question = chat.draft.trim();
    const reply = conversation(
      question,
      { chat: selected, step: chat.turns.length },
      trip,
    );
    if (
      !reply ||
      (skipLocalRecall &&
        (reply.key === "recallRoute" || reply.key === "recallTrip"))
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
    complete(
      selected,
      { question, answer, local: true, source: reply.source },
      { trip: reply.trip },
    );
    return true;
  },
  select: (selected) => set({ selected }),
  start: () => {
    const { chats, nextId } = get();
    const empty = chats.find((c) => !c.turns.length && !c.draft);
    if (empty) set({ selected: empty.id });
    else
      set({
        chats: [blank(nextId), ...chats],
        selected: nextId,
        nextId: nextId + 1,
      });
  },
  edit: (draft) =>
    set((s) => ({
      chats: s.chats.map((c) => (c.id === s.selected ? { ...c, draft } : c)),
    })),
  send: () => {
    const { selected, chats } = get();
    const current = chats.find((c) => c.id === selected)!;
    const question = current.draft.trim();
    if (!question) return;
    get().complete(selected, { question, answer: fixture(question) });
  },
  complete: (id, turn, change) =>
    set((s) => {
      const chat = s.chats.find((c) => c.id === id)!;
      const created = Date.now();
      const trip = change
        ? change.trip
        : s.trip?.confirmed
          ? s.trip
          : undefined;
      const updated = {
        ...chat,
        draft: chat.draft.trim() === turn.question ? "" : chat.draft,
        turns: [...chat.turns, { ...turn, created }],
      };
      return { trip, chats: [updated, ...s.chats.filter((c) => c.id !== id)] };
    }),
}));
