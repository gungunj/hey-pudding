import type { Chat } from "../chat/session";
import type { Trip } from "@agent-runtime/memory/memory";
import { describe, type Memory } from "@agent-runtime/memory/records";
import { noteId, type Citation, type Note } from "./notes";

export type DistillLabels = {
  fallbackTitle: string;
  decisions: string;
  events: string;
  preferences: string;
  trip: string;
  openRoute: string;
  discussion: string;
  replyLabel: string;
  turnLabel: (n: number) => string;
};

export function distillChat(
  chat: Chat,
  memories: Memory[],
  trip: Trip | undefined,
  labels: DistillLabels,
): Note {
  const first = chat.turns[0]?.question.trim().replace(/\s+/g, " ") || "";
  const heading =
    first.length > 60
      ? first.slice(0, 60).trim() + "…"
      : first || labels.fallbackTitle;
  const chatMemories = memories.filter((m) => m.source?.chat === chat.id);
  const byCategory = (cat: Memory["category"]) =>
    chatMemories.filter((m) => m.category === cat);

  const lines: string[] = [`# ${heading}`, ""];

  const groups: [string, Memory[]][] = [
    [labels.decisions, byCategory("decision")],
    [labels.events, byCategory("event")],
    [labels.preferences, byCategory("preference")],
  ];
  for (const [section, items] of groups) {
    if (!items.length) continue;
    lines.push(`## ${section}`, "");
    for (const item of items) {
      lines.push(
        `- ${describe(item)} · ${labels.turnLabel(item.source!.step + 1)}`,
      );
    }
    lines.push("");
  }

  if (trip?.confirmed && trip.source.chat === chat.id) {
    lines.push(`## ${labels.trip}`, "");
    lines.push(
      `- ${trip.start} – ${trip.end}${trip.routeOpen ? ` · ${labels.openRoute}` : ""}`,
      "",
    );
  }

  if (chat.turns.length) {
    lines.push(`## ${labels.discussion}`, "");
    chat.turns.forEach((turn, idx) => {
      const q = turn.question.trim();
      const a = turn.answer.trim();
      lines.push(`### ${idx + 1}. ${q.split("\n")[0]}`, "");
      if (q.includes("\n")) {
        lines.push(q, "");
      }
      if (a) {
        lines.push(`> ${labels.replyLabel}`, "", a, "");
      }
    });
  }

  const sources: Citation[] = chat.turns.map((turn, step) => ({
    chat: chat.id,
    step,
    created: turn.created ?? 0,
  }));

  return {
    id: noteId(),
    base: null,
    text: lines.join("\n").trim(),
    sources,
  };
}
