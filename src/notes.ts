import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Source } from "../runtime/memory";
import type { Chat } from "./session";

export type Citation = Source & { created: number };
export type Note = {
  id: string;
  base: string | null;
  text: string;
  sources: Citation[];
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

// Store only numeric references in the footer. The editable Markdown is independent.
export function decode([id, base]: [string, string]): Note {
  const footer =
    /\n\n<!-- pudding:v1 (\d+:\d+:\d+(?: \d+:\d+:\d+)*) -->\n?$/.exec(base);
  const sources = footer
    ? footer[1].split(" ").map((item) => {
        const [chat, step, created] = item.split(":").map(Number);
        return { chat, step, created };
      })
    : [];
  return {
    id,
    base,
    text: footer ? base.slice(0, footer.index) : base,
    sources,
  };
}

export function encode(note: Note) {
  const refs = note.sources
    .map((s) => [s.chat, s.step, s.created].join(":"))
    .join(" ");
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
