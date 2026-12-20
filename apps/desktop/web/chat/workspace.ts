import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { request, type Projection } from "@agent-runtime/memory/client";
import {
  registerSyncMemory,
  syncMemory,
  useMemoryNotice,
  useProjection,
  type MemoryNoticeItem,
} from "@agent-runtime/memory/projection";
import { scopeOf, useSession, type Chat } from "./session";
import { day, tripId, type Trip } from "@agent-runtime/memory/memory";

import type { Memory } from "@agent-runtime/memory/records";

type Snapshot = {
  memories?: Memory[];
  memorySeq?: number;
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
        (m.source
          ? !byId.get(m.source.chat)?.turns[m.source.step]
          : !m.version) ||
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

type MemoryChange =
  | ({ action: "store" } & Memory)
  | {
      action: "move";
      expectedVersion: number;
      id: string;
      due: string;
      zone: string;
    }
  | { action: "forget"; expectedVersion: number; id: string }
  | ({ action: "trip" } & Trip)
  | { action: "clearTrip"; id: string; expectedVersion: number };

function memoryChanges(previous: Snapshot, next: Snapshot): MemoryChange[] {
  const changes: MemoryChange[] = [];
  const switching = scopeOf(previous) !== scopeOf(next);
  if (previous.memories !== next.memories) {
    const saved = new Map(previous.memories?.map((m) => [m.id, m]));
    // Newest first in the list, oldest first in SQLite row order.
    for (const m of [...(next.memories ?? [])].reverse()) {
      const prior = saved.get(m.id);
      saved.delete(m.id);
      if (!prior && !m.version) changes.push({ ...m, action: "store" });
      else if (prior && prior !== m && m.due && m.zone)
        changes.push({
          action: "move",
          expectedVersion: prior.version ?? 1,
          id: m.id,
          due: m.due,
          zone: m.zone,
        });
    }
    for (const [id, m] of saved)
      if (
        !switching &&
        (!m.source || next.chats.some((c) => c.id === m.source?.chat))
      )
        changes.push({ action: "forget", id, expectedVersion: m.version ?? 1 });
  }
  if (previous.trip !== next.trip) {
    const old = previous.trip;
    if (next.trip)
      changes.push({
        ...next.trip,
        action: "trip",
        version:
          !switching &&
          old?.source.chat === next.trip.source.chat &&
          old.source.step === next.trip.source.step
            ? (old.version ?? 1)
            : undefined,
      });
    else if (
      !switching &&
      old &&
      old.end >= day(old.zone) &&
      next.chats.some((c) => c.id === old.source.chat)
    )
      changes.push({
        action: "clearTrip",
        id: tripId(old.source),
        expectedVersion: old.version ?? 1,
      });
  }
  return changes;
}

export function patchFor(revision: number, previous: Snapshot, next: Snapshot) {
  const saved = new Map(previous.chats.map((c) => [c.id, c]));
  const changes = [];
  for (const chat of next.chats) {
    const prior = saved.get(chat.id);
    saved.delete(chat.id);
    if (prior === chat) continue;
    const offset = prior?.turns.length ?? 0;
    changes.push({
      id: chat.id,
      scope: chat.scope ?? "personal",
      draft: chat.draft,
      offset,
      turns: chat.turns.slice(offset),
    });
  }
  const { selected, nextId } = next;
  return {
    revision,
    state: {
      selected,
      nextId,
      order: next.chats.map((c) => c.id),
    },
    memory: memoryChanges(previous, next),
    removed: [...saved.keys()],
    changes,
  };
}

export { syncMemory, useProjection };
export async function initialize() {
  try {
    const data = await invoke<Saved>("load_workspace");
    const snapshot = restore(data);
    useSession.setState(snapshot);
    let previous = { ...snapshot, chats: data.chats };
    let revision = data.revision;
    let writing: Promise<void> | null = null;
    let latest = useSession.getState();
    let applying = false;
    let generation = 0;
    let refreshNeeded = false;
    const desktop = typeof window !== "undefined";
    registerSyncMemory(async (force = false) => {
      if (!desktop) return;
      while (writing) await writing;
      if (useDisk.getState().error) throw Error("disk");
      const scope_id = scopeOf(latest);
      const current = useProjection.getState().current;
      const ticket = ++generation;
      if (!force && !refreshNeeded && current?.scope.id === scope_id) {
        const delta = await request<{ changes: unknown[] }>("changes_since", {
          scope_id,
          after_seq: current.snapshot_seq,
          limit: 1,
        });
        if (!delta.changes.length) return;
      }
      const projection = await request<Projection>("projection", { scope_id });
      if (writing || ticket !== generation || scope_id !== scopeOf(latest))
        return;
      // A draft save can invalidate a pending read. Keep the refresh queued
      // until the latest projection has actually arrived.
      refreshNeeded = false;
      applying = true;
      try {
        useSession.setState({
          memories: projection.memories,
          trip: projection.trip,
        });
        latest = useSession.getState();
        previous = revision === 0 ? { ...latest, chats: data.chats } : latest;
        useProjection.setState((s) => ({
          current: projection,
          epoch: s.epoch + 1,
        }));
      } finally {
        applying = false;
      }
    });
    // Coalesce edits within one space only. Skipping the intermediate space
    // in A → B → A would interpret the cleared projection as explicit deletions.
    const pending: Snapshot[] = [];
    function flush() {
      if (writing) return;
      generation++;
      const run = (async () => {
        try {
          while (pending.length) {
            const captured = pending[0];
            const patch = patchFor(revision, previous, captured);
            refreshNeeded ||=
              !!patch.memory.length ||
              !!patch.removed.length ||
              scopeOf(previous) !== scopeOf(captured);
            await invoke("save_workspace", { patch });
            if (desktop) {
              for (const change of patch.changes) {
                change.turns.forEach((turn, idx) => {
                  if (
                    !turn.extractionId ||
                    !turn.model ||
                    turn.local ||
                    turn.noRecord
                  )
                    return;
                  const call = invoke<Omit<MemoryNoticeItem, "scopeId" | "chat" | "step">[]>(
                    "extract_turn_memories",
                    {
                      id: turn.extractionId,
                      chat: change.id,
                      step: change.offset + idx,
                      scopeId: change.scope,
                    },
                  );
                  if (call && typeof call.then === "function") {
                    void call
                      .then((items) => {
                        if (
                          Array.isArray(items) &&
                          items.length > 0 &&
                          useSession.getState().selected === change.id &&
                          scopeOf(useSession.getState()) === change.scope
                        ) {
                          useMemoryNotice
                            .getState()
                            .set(
                              items.map((m) => ({
                                ...m,
                                scopeId: change.scope,
                                chat: change.id,
                                step: change.offset + idx,
                              })),
                            );
                        }
                        // Review-only writes and evidence changes have no chat notice.
                        void syncMemory().catch(() => {});
                      })
                      .catch(() => {});
                  }
                });
              }
            }
            previous = captured;
            revision++;
            pending.shift();
          }
          useDisk.setState({ error: undefined, retry: undefined });
        } catch (error) {
          useDisk.setState(
            error === "storageConflict"
              ? { error: "storageConflict", retry: undefined }
              : { error: "storageError", retry: flush },
          );
        } finally {
          writing = null;
          if (refreshNeeded && !useDisk.getState().error) {
            void syncMemory(true).catch(() => {});
          }
        }
      })();
      writing = run;
    }
    useSession.subscribe((s) => {
      if (applying) return;
      if (latest.selected !== s.selected) {
        useMemoryNotice.getState().clear();
        useProjection.setState({
          includePrefs: false,
          preferences: [],
          ...(scopeOf(latest) !== scopeOf(s) ? { current: undefined } : {}),
        });
      }
      const tail = pending.at(-1);
      if (
        tail &&
        (!writing || pending.length > 1) &&
        scopeOf(tail) === scopeOf(s)
      )
        pending[pending.length - 1] = s;
      else pending.push(s);
      latest = s;
      if (!useDisk.getState().error) void flush();
    });
    if (desktop) {
      const refresh = () => {
        void syncMemory().catch(() => {});
      };
      window.addEventListener("focus", refresh);
      document.addEventListener("visibilitychange", refresh);
      window.setInterval(refresh, 10000);
      void import("@tauri-apps/api/event")
        .then(({ listen }) => listen("memory-changed", refresh))
        .catch(() => {});
      await syncMemory(true);
    }
  } catch {
    // A failed read must never replace existing data with a blank workspace.
    useDisk.setState({ error: "loadError" });
  }
  useSession.getState().expire();
}
