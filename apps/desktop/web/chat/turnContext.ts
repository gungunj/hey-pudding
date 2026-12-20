import type { Chat, Turn } from "./session";
import { describe, type Memory } from "@agent-runtime/memory/records";
import { tripId, type Trip } from "@agent-runtime/memory/memory";
import type {
  TurnContextChange,
  TurnContextMemory,
  TurnContextResponse,
} from "@agent-runtime/memory/client";

export function isExplicitlyCited(
  answer: string,
  item:
    | { kind: "wiki"; title: string }
    | { kind: "memory"; title?: string; body?: string; dates?: string }
    | { kind: "trip"; dates?: string },
): boolean {
  const text = answer.trim();
  if (!text) return false;
  const lower = text.toLowerCase();
  if (item.kind === "wiki") {
    const title = item.title.trim();
    if (!title) return false;
    return (
      lower.includes(`[[${title.toLowerCase()}]]`) ||
      lower.includes(`《${title.toLowerCase()}》`) ||
      lower.includes(title.toLowerCase())
    );
  }
  if (item.kind === "trip") {
    if (!item.dates) return false;
    const parts = item.dates.split(/\s*[–—]\s*|\s+-\s+/).filter(Boolean);
    return parts.some((p) => p.length >= 8 && text.includes(p));
  }
  if (item.dates && text.includes(item.dates)) return true;
  if (item.title) {
    const clean = item.title.trim().toLowerCase();
    if (clean.length >= 2 && lower.includes(clean)) return true;
  }
  if (item.body) {
    const clean = item.body.trim().toLowerCase();
    if (clean.length >= 4 && lower.includes(clean)) return true;
  }
  return false;
}

export function formatEventDates(
  event: TurnContextMemory["event"],
): string | undefined {
  if (!event) return undefined;
  if (event.start_date && event.end_date) {
    return `${event.start_date} – ${event.end_date}`;
  }
  return event.due_date || undefined;
}

export function resolvePreviewTurnContext(
  turn: Turn,
  chatId: number,
  step: number,
  memories: Memory[],
  trip: Trip | undefined,
  scopeId: string,
): TurnContextResponse {
  const mapMemory = (
    id: string,
    expectedVersion?: number | null,
  ): TurnContextMemory => {
    if (trip && tripId(trip.source) === id) {
      if (expectedVersion && trip.version && trip.version !== expectedVersion) {
        return {
          id,
          scope_id: scopeId,
          status: "unavailable",
          kind: "event",
          version: expectedVersion,
          current_version: trip.version,
        };
      }
      return {
        id,
        scope_id: scopeId,
        status: "current",
        kind: "event",
        body: "",
        version: trip.version ?? 1,
        event: {
          start_date: trip.start,
          end_date: trip.end,
          zone: trip.zone,
          route_open: trip.routeOpen,
        },
        source: trip.source,
      };
    }
    const found = memories.find((m) => m.id === id);
    if (!found) {
      return {
        id,
        scope_id: scopeId,
        status: "forgotten",
        version: expectedVersion ?? null,
      };
    }
    if (expectedVersion && found.version && found.version !== expectedVersion) {
      return {
        id,
        scope_id: scopeId,
        status: "unavailable",
        kind: found.category,
        version: expectedVersion,
        current_version: found.version,
      };
    }
    return {
      id: found.id,
      scope_id: scopeId,
      status: "current",
      kind: found.category,
      body: describe(found),
      version: found.version ?? 1,
      source: found.source ?? null,
    };
  };

  const sentIds = turn.local
    ? []
    : turn.context?.sent
      ? turn.context.sent
          .filter(
            (r): r is Extract<typeof r, { kind: "memory" | "trip" }> =>
              r.kind !== "wiki",
          )
          .map((r) => ({ id: r.id, version: r.version }))
      : (turn.memoryIds ?? []).map((id) => ({ id, version: undefined }));

  const localIds = turn.local
    ? turn.context?.localBasis?.memories
      ? turn.context.localBasis.memories.map((m) => ({
          id: m.id,
          version: m.version,
        }))
      : [
          ...(turn.memoryIds ?? []).map((id) => ({ id, version: undefined })),
          ...(turn.context?.localBasis?.trip
            ? [{ id: turn.context.localBasis.trip.id, version: turn.context.localBasis.trip.version }]
            : []),
        ]
    : (turn.context?.localRelated ?? []).map((m) => ({
        id: m.id,
        version: m.version,
      }));

  const changes: TurnContextChange[] = memories
    .filter((m) => m.source?.chat === chatId && m.source.step === step)
    .map((m) => ({
      id: m.id,
      scope_id: scopeId,
      change_kind: "created" as const,
      kind: m.category,
      title: "",
      body: describe(m),
      version: m.version ?? 1,
      confirmation: "confirmed",
      status: "active",
      source: m.source ?? null,
    }));

  if (
    trip?.confirmed &&
    trip.source.chat === chatId &&
    (trip.source.step === step || (trip.askedAt ?? trip.source.step) + 1 === step)
  ) {
    changes.unshift({
      id: tripId(trip.source),
      scope_id: scopeId,
      change_kind: trip.source.step === step ? "created" : "updated",
      kind: "event",
      title: "",
      body: "",
      version: trip.version ?? 1,
      confirmation: "confirmed",
      status: "active",
      event: {
        start_date: trip.start,
        end_date: trip.end,
        zone: trip.zone,
        route_open: trip.routeOpen,
      },
      source: trip.source,
    });
  }

  return {
    sent_memories: sentIds.map((r) => mapMemory(r.id, r.version)),
    local_memories: localIds.map((r) => mapMemory(r.id, r.version)),
    changes,
  };
}

export function sentCounts(turn: Turn): {
  memories: number;
  wiki: number;
  trip: number;
  total: number;
} {
  if (turn.local) return { memories: 0, wiki: 0, trip: 0, total: 0 };
  if (turn.context?.sent) {
    const memories = turn.context.sent.filter((r) => r.kind === "memory").length;
    const wiki = turn.context.sent.filter((r) => r.kind === "wiki").length;
    const trip = turn.context.sent.filter((r) => r.kind === "trip").length;
    return { memories, wiki, trip, total: memories + wiki + trip };
  }
  const memories = turn.memoryIds?.length ?? 0;
  const wiki = turn.references?.filter((r) => r.kind === "wiki").length ?? 0;
  const trip = turn.references?.filter((r) => r.kind === "trip").length ?? 0;
  return { memories, wiki, trip, total: memories + wiki + trip };
}

export function quoteForSource(
  chats: Chat[],
  source?: { chat: number; step: number } | null,
): string | undefined {
  if (!source) return undefined;
  return chats.find((c) => c.id === source.chat)?.turns[source.step]?.question;
}
