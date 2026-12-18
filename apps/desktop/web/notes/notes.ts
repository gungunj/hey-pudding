import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Source, Trip } from "@agent-runtime/memory/memory";
import type { Chat } from "../chat/session";

export type Citation = Source & { created: number };
export type Note = {
  id: string;
  base: string | null;
  text: string;
  sources: Citation[];
  materialId?: string;
};
const preview = new Map<string, string>();
export const noteId = () => crypto.randomUUID().replaceAll("-", "");

export function title(text: string) {
  return text
    .trim()
    .split("\n")[0]
    .replace(/^#+\s+/, "");
}

export function resolveSource(chats: Chat[], source: Citation) {
  const turn = chats.find((c) => c.id === source.chat)?.turns[source.step];
  return turn && (turn.created ?? 0) === source.created ? turn : undefined;
}

// Keep file digests and chat references out of editable Markdown. Read legacy v1 notes too.
export function decode([id, base]: [string, string]): Note {
  const footer =
    /\n\n<!-- pudding:(?:v1 |v2 ([a-f0-9]{64}) )(\d+:\d+:\d+(?: \d+:\d+:\d+)*)? -->\n?$/.exec(
      base,
    );
  const sources = footer?.[2]
    ? footer[2].split(" ").map((item) => {
        const [chat, step, created] = item.split(":").map(Number);
        return { chat, step, created };
      })
    : [];
  return {
    id,
    base,
    ...(footer?.[1] ? { materialId: footer[1] } : {}),
    text: footer ? base.slice(0, footer.index) : base,
    sources,
  };
}

export function encode(note: Note) {
  const refs = note.sources
    .map((s) => [s.chat, s.step, s.created].join(":"))
    .join(" ");
  if (note.materialId)
    return (
      note.text +
      "\n\n<!-- pudding:v2 " +
      note.materialId +
      " " +
      refs +
      " -->\n"
    );
  return refs
    ? note.text + "\n\n<!-- pudding:v1 " + refs + " -->\n"
    : note.text;
}

export function append(note: Note, source: Citation, question: string): Note {
  if (
    note.sources.some(
      (s) =>
        s.chat === source.chat &&
        s.step === source.step &&
        s.created === source.created,
    )
  )
    return note;
  const text = note.text ? note.text + "\n\n" + question : "# " + question;
  return { ...note, text, sources: [...note.sources, source] };
}

export async function listNotes() {
  const rows = isTauri()
    ? await invoke<[string, string][]>("list_notes")
    : [...preview.entries()];
  return rows
    .map(decode)
    .sort((a, b) => title(a.text).localeCompare(title(b.text)));
}
export async function saveNote(note: Note) {
  const { id, base } = note;
  const body = encode(note);
  if (isTauri()) await invoke("save_note", { id, base, body });
  else {
    const current = preview.get(id) ?? null;
    if (current !== base && current !== body) throw "noteConflict";
    preview.set(id, body);
  }
  return { ...note, base: body };
}

// ponytail: linear scan of the already loaded library. Index when it no longer fits in memory.
export function searchLibrary(notes: Note[], chats: Chat[], query: string) {
  const term = query.trim().toLowerCase();
  const turns: { source: Citation; excerpt: string }[] = [];
  if (!term) return { matches: notes, turns };
  for (const chat of chats) {
    chat.turns.forEach(({ question, answer, created }, step) => {
      for (const text of [question, answer]) {
        const index = text.toLowerCase().indexOf(term);
        if (index < 0) continue;
        const start = Math.max(0, index - 24);
        turns.push({
          source: { chat: chat.id, step, created: created ?? 0 },
          excerpt:
            (start ? "…" : "") + text.slice(start, index + term.length + 60),
        });
        break;
      }
    });
  }
  return {
    matches: notes.filter((n) => n.text.toLowerCase().includes(term)),
    turns,
  };
}

// A note can cite the current turn or its original message. Neither makes
// that note an input to the model.
export function turnLinks(
  chats: Chat[],
  point: Citation,
  notes: Note[],
  trip?: Trip,
) {
  const turn = resolveSource(chats, point);
  if (!turn) return;
  const source = turn.source;
  const original =
    source && chats.find((c) => c.id === source.chat)?.turns[source.step];
  const matchesTrip = (s: Source | undefined) =>
    s?.chat === trip?.source.chat && s?.step === trip?.source.step;
  const related =
    trip?.confirmed &&
    (matchesTrip(point) ||
      (original && matchesTrip(source)) ||
      (turn.local &&
        point.chat === trip.source.chat &&
        trip.askedAt !== undefined &&
        point.step === trip.askedAt + 1));
  return {
    turn,
    original,
    trip: related ? trip : undefined,
    notes: notes.filter((note) =>
      note.sources.some((s) => {
        const cited = resolveSource(chats, s);
        return cited && (cited === turn || cited === original);
      }),
    ),
  };
}
