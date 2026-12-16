import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Markdown } from "../../src/shared/Markdown";
import { Changes } from "../../src/notes/NoteDialog";
import {
  append,
  decode,
  encode,
  listNotes,
  resolveSource,
  saveNote,
  searchLibrary,
  turnLinks,
  type Note,
} from "../../src/notes/notes";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("../../src/chat/session", () => ({ useSession: () => [] }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));
const source = { chat: 0, step: 0, created: 123 };
const fresh: Note = { id: "first", base: null, text: "", sources: [] };

it("keeps citations through edits and never stores the assistant response in the footer", () => {
  const turn = { question: "配色", answer: "Try green", created: 123 };
  const chats = [{ id: 0, draft: "", turns: [turn] }];
  const note = append(fresh, source, turn.question);
  expect(note.text).toBe("# 配色");
  const edited = { ...note, text: "# Colors\n\nBlue\n" };
  const raw = encode(edited);
  expect(raw).not.toContain(turn.answer);
  expect(raw).not.toContain(turn.question);
  const reopened = decode([note.id, raw]);
  expect(reopened).toEqual({ ...edited, base: raw });
  expect(resolveSource(chats, reopened.sources[0])).toBe(turn);
  expect(resolveSource([], source)).toBeUndefined();
  expect(resolveSource(chats, { ...source, created: 456 })).toBeUndefined();
});

it("rejects stale writes, discards without writing and deduplicates across chats and retries", async () => {
  const first = await saveNote(append(fresh, source, "Palette"));
  const next = { ...source, chat: 1 };
  const draft = append(first, next, "蓝色");
  expect(await listNotes()).toEqual([first]);
  expect(append(draft, next, "蓝色")).toBe(draft);
  const saved = await saveNote(draft);
  expect(await saveNote(draft)).toEqual(saved);
  await expect(saveNote({ ...first, text: "stale" })).rejects.toBe(
    "noteConflict",
  );
  expect(await listNotes()).toEqual([saved]);
  expect(saved.sources).toEqual([source, next]);
  expect(saved.text).toBe("# Palette\n\n蓝色");
});

it("searches notes and chat history including short CJK terms", () => {
  const notes: Note[] = [
    { id: "n1", base: null, text: "# 项目配色\n主色调暖黄", sources: [] },
    {
      id: "n2",
      base: null,
      text: "# Weekend Plan\nCoastal train",
      sources: [],
    },
  ];
  const chats = [
    {
      id: 2,
      draft: "",
      turns: [
        {
          question: "讨论下配色方案",
          answer: "可以用暖黄色和奶油白",
          created: 10,
        },
        {
          question: "Any route?",
          answer: "Check the coastal bus",
          created: 20,
        },
      ],
    },
  ];
  expect(searchLibrary(notes, chats, "   ")).toEqual({
    matches: notes,
    turns: [],
  });
  const zh = searchLibrary(notes, chats, "配色");
  expect(zh.matches.map((n) => n.id)).toEqual(["n1"]);
  expect(zh.turns).toEqual([
    { source: { chat: 2, step: 0, created: 10 }, excerpt: "讨论下配色方案" },
  ]);
  const en = searchLibrary(notes, chats, "COASTAL");
  expect(en.matches.map((n) => n.id)).toEqual(["n2"]);
  expect(en.turns).toEqual([
    {
      source: { chat: 2, step: 1, created: 20 },
      excerpt: "Check the coastal bus",
    },
  ]);
});

it("renders GFM Markdown safely without remote images, clickable links or raw HTML", () => {
  const html = renderToStaticMarkup(
    createElement(Markdown, {
      text: [
        "# Heading",
        "",
        "| A | B |",
        "| - | - |",
        "| 1 | 2 |",
        "",
        "- [x] Done",
        "~~old~~ [Docs](https://example.com) ![logo](https://example.com/a.png)",
        "<script>alert(1)</script><img src=x onerror=alert(1)>",
      ].join("\n"),
    }),
  );
  expect(html).toContain("<h1>Heading</h1>");
  expect(html).toContain("<table>");
  expect(html).toContain("<del>old</del>");
  expect(html).toContain("Docs (https://example.com)");
  expect(html).toContain("logo");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<a ");
  expect(html).not.toContain("<script");
});

it("renders line-by-line additions and removals in Changes", () => {
  const html = renderToStaticMarkup(
    createElement(Changes, {
      before: "# 配色\n蓝色\n",
      after: "# 配色\n暖黄\n奶油白\n",
    }),
  );
  expect(html).toContain("<del>− 蓝色\n</del>");
  expect(html).toContain("<ins>+ 暖黄\n+ 奶油白\n</ins>");
});

it("keeps recalled citations distinct from notes, expired memories and unrelated turns", () => {
  const first = {
    id: 0,
    draft: "",
    turns: [{ question: "海边", answer: "日期？", created: 123 }],
  };
  const recall = { chat: 1, step: 0, created: 456 };
  const second = {
    id: 1,
    draft: "",
    turns: [
      { question: "昨天？", answer: "路线", created: 456, source, local: true },
      { question: "颜色", answer: "蓝", created: 789 },
    ],
  };
  const chats = [first, second];
  const trip = {
    start: "2026-12-19",
    end: "2026-12-20",
    zone: "UTC",
    source,
    routeOpen: true,
    confirmed: true,
  };
  const note = append(append(fresh, source, "海边"), recall, "昨天？");
  const stale = { ...fresh, sources: [{ ...source, created: 999 }] };
  expect(turnLinks(chats, recall, [note, stale], trip)).toMatchObject({
    original: first.turns[0],
    trip,
    notes: [note],
  });
  expect(turnLinks(chats, recall, [note])).toMatchObject({
    trip: undefined,
    notes: [note],
  });
  expect(
    turnLinks(chats, { ...recall, step: 1, created: 789 }, [note], trip),
  ).toMatchObject({ trip: undefined, notes: [] });
  expect(
    turnLinks([second], recall, [append(fresh, source, "海边")]),
  ).toMatchObject({ original: undefined, notes: [] });
  expect(turnLinks(chats, { ...recall, created: 999 }, [note])).toBeUndefined();
});

it("keeps a read-only file link through edits and appended chat citations", () => {
  const materialId = "a".repeat(64);
  const fileNote = {
    ...fresh,
    materialId,
    text: "# 原始记录\n\n<!-- pudding:v1 1:2:3 -->\n",
  };
  const restored = decode([fresh.id, encode(fileNote)]);
  expect(restored).toMatchObject({
    materialId,
    sources: [],
    text: fileNote.text,
  });
  const edited = append({ ...restored, text: "新的摘要" }, source, "引用");
  expect(decode([edited.id, encode(edited)])).toMatchObject({
    materialId,
    sources: [source],
    text: "新的摘要\n\n引用",
  });
});
