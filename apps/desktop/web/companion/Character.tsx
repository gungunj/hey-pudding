import { createContext, useContext } from "react";
import { PuddingAvatar, type PuddingState } from "./PuddingAvatar";

export const Pose = createContext<PuddingState>("idle");
export function Character({ still = false }: { still?: boolean }) {
  const state = useContext(Pose);
  return (
    <PuddingAvatar
      className="character"
      state={still ? "idle" : state}
      animate={!still}
    />
  );
}

export const statusLabel = {
  idle: "online",
  trip: "mapMode",
  working: "thinking",
  waiting: "awaiting",
  writing: "writingNote",
  study: "studying",
} as const;
