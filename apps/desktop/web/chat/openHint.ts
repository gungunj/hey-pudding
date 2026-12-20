import type { Chat } from "./session";
import type { Trip } from "@agent-runtime/memory/memory";
import { describe, type Memory } from "@agent-runtime/memory/records";

export type OpenHint = {
  key: string;
  kind: "trip" | "memory";
  text: string;
  dates?: string;
  sourceChatId: number;
  step: number;
};

const DISMISSED_KEY = "pudding.dismissedHints";
const OPEN_MARKER = /未定|待定|还没定|待确认|\b(undecided|tbd|open|pending)\b/i;

export function loadDismissedHints(): Set<string> {
  try {
    const raw = localStorage.getItem(DISMISSED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((v): v is string => typeof v === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

export function dismissHintKey(key: string): Set<string> {
  const next = loadDismissedHints();
  next.add(key);
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify([...next]));
  } catch {
    // Ignore storage quota or SSR errors.
  }
  return next;
}

export function pickOpenHint(
  chats: Chat[],
  activeChatId: number,
  trip: Trip | undefined,
  memories: Memory[],
  dismissed: ReadonlySet<string>,
): OpenHint | undefined {
  if (
    trip?.confirmed &&
    trip.routeOpen &&
    trip.source.chat !== activeChatId &&
    chats.some((c) => c.id === trip.source.chat)
  ) {
    const key = `trip:${trip.source.chat}:${trip.source.step}`;
    if (!dismissed.has(key)) {
      return {
        key,
        kind: "trip",
        text: chats.find((c) => c.id === trip.source.chat)?.turns[trip.source.step]
          ?.question ?? "",
        dates: `${trip.start} – ${trip.end}`,
        sourceChatId: trip.source.chat,
        step: trip.source.step,
      };
    }
  }
  for (const m of memories) {
    if (!m.source || m.source.chat === activeChatId) continue;
    if (!chats.some((c) => c.id === m.source!.chat)) continue;
    const text = describe(m);
    if (!OPEN_MARKER.test(text)) continue;
    const key = `memory:${m.id}`;
    if (dismissed.has(key)) continue;
    return {
      key,
      kind: "memory",
      text,
      sourceChatId: m.source.chat,
      step: m.source.step,
    };
  }
  return undefined;
}
