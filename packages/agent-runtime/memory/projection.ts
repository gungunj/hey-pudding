import { create } from "zustand";
import type { Projection } from "@agent-runtime/memory/client";
import type { Memory } from "@agent-runtime/memory/records";

export const useProjection = create<{
  current?: Projection;
  includePrefs?: boolean;
  preferences?: Memory[];
  epoch: number;
}>(() => ({ epoch: 0 }));

type SyncHandler = (force?: boolean) => Promise<void>;

let handler: SyncHandler = async () => {};

export function registerSyncMemory(next: SyncHandler) {
  handler = next;
}

export function syncMemory(force = false): Promise<void> {
  return handler(force);
}
