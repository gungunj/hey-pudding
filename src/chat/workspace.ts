import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { useSession, type Chat } from "./session";
import type { Trip } from "../memory/memory";

import type { Memory } from "../memory/records";

type Snapshot = {
  memories?: Memory[];
  chats: Chat[];
  selected: number;
  nextId: number;
  trip?: Trip;
};
type Saved = {
  revision: number;
  chats: Chat[];
  state: Omit<Snapshot, "chats"> & { order: number[] };
};
export const useDisk = create<{ error?: string; retry?: () => void }>(
  () => ({}),
);

export function restore({ state, chats, revision }: Saved): Snapshot {
  if (!revision && chats.length === 0)
    return {
      memories: [],
      chats: [{ id: 0, draft: "", turns: [] }],
      selected: 0,
      nextId: 1,
    };
  const { order, selected, nextId, trip } = state;
  const byId = new Map(chats.map((c) => [c.id, c]));
  if (
    !byId.has(selected) ||
    byId.size !== order.length ||
    new Set(order).size !== order.length ||
    order.some((id) => !byId.has(id) || id >= nextId)
  )
    throw Error();
  if (trip && !byId.get(trip.source.chat)?.turns[trip.source.step])
    throw Error();
  const memories = state.memories ?? [];
  if (
    new Set(memories.map((m) => m.id)).size !== memories.length ||
    memories.some(
      (m) =>
        !byId.get(m.source.chat)?.turns[m.source.step] ||
        typeof m.text !== "string" ||
        !["event", "decision", "preference"].includes(m.category),
    )
  )
    throw Error();
  return {
    selected,
    nextId,
    trip,
    memories,
    chats: order.map((id) => byId.get(id)!),
  };
}

export function patchFor(revision: number, previous: Chat[], next: Snapshot) {
  const saved = new Map(previous.map((c) => [c.id, c]));
  const changes = [];
  for (const chat of next.chats) {
    const prior = saved.get(chat.id);
    saved.delete(chat.id);
    if (prior === chat) continue;
    const offset = prior?.turns.length ?? 0;
    changes.push({
      id: chat.id,
      draft: chat.draft,
      offset,
      turns: chat.turns.slice(offset),
    });
  }
  const { selected, nextId, trip } = next;
  return {
    revision,
    state: {
      selected,
      nextId,
      trip,
      memories: next.memories,
      order: next.chats.map((c) => c.id),
    },
    removed: [...saved.keys()],
    changes,
  };
}

export async function initialize() {
  try {
    const data = await invoke<Saved>("load_workspace");
    const snapshot = restore(data);
    useSession.setState(snapshot);
    let previous = data.chats;
    let revision = data.revision;
    let writing = false;
    let latest = useSession.getState();
    async function flush() {
      if (writing) return;
      writing = true;
      try {
        let captured;
        do {
          captured = latest;
          await invoke("save_workspace", {
            patch: patchFor(revision, previous, captured),
          });
          previous = captured.chats;
          revision++;
        } while (captured !== latest);
        useDisk.setState({ error: undefined, retry: undefined });
      } catch (error) {
        useDisk.setState(
          error === "storageConflict"
            ? { error: "storageConflict", retry: undefined }
            : { error: "storageError", retry: flush },
        );
      } finally {
        writing = false;
      }
    }
    useSession.subscribe((s) => {
      latest = s;
      if (!useDisk.getState().error) void flush();
    });
  } catch {
    // A failed read must never replace existing data with a blank workspace.
    useDisk.setState({ error: "loadError" });
  }
  useSession.getState().expire();
}
