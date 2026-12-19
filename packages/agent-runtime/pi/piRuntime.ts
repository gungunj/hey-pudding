import type { Profile } from "@agent-runtime/pi/models";

type Hooks = {
  retrieve: (question: string) => Promise<void>;
  request: (question: string, delta: (text: string) => void) => Promise<string>;
  update: (text: string) => void;
};

// The Rust `agent-runtime` crate owns the turn lifecycle and outbound gate.
export async function runPi(
  _profile: Profile,
  question: string,
  signal: AbortSignal,
  hooks: Hooks,
) {
  signal.throwIfAborted();
  await hooks.retrieve(question);
  signal.throwIfAborted();
  const answer = await hooks.request(question, (delta) => {
    if (!signal.aborted) hooks.update(delta);
  });
  if (signal.aborted) throw "cancelled";
  if (!answer.trim()) throw "streamError";
  return answer;
}
