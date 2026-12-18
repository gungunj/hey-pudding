import { runAgentLoop } from "@earendil-works/pi-agent-core";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { Profile } from "@agent-runtime/pi/models";

type Hooks = {
  retrieve: (question: string) => Promise<void>;
  request: (question: string, delta: (text: string) => void) => Promise<string>;
  update: (text: string) => void;
};

// Pi owns the turn lifecycle. Only the Rust bridge may access a model.
export async function runPi(
  profile: Profile,
  question: string,
  signal: AbortSignal,
  hooks: Hooks,
) {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const model: Model<"openai-completions"> = {
    api: "openai-completions",
    id: profile.model,
    name: profile.model,
    provider: profile.provider,
    baseUrl: profile.base,
    input: ["text"],
    reasoning: false,
    cost,
    contextWindow: 8192,
    maxTokens: 2048,
  };
  let failure: unknown;
  let requested = false;
  const messages = await runAgentLoop(
    [{ role: "user", content: question, timestamp: Date.now() }],
    { messages: [], tools: [] },
    {
      model,
      identity: { attribution: null },
      transformContext: async (messages) => {
        signal.throwIfAborted();
        await hooks.retrieve(question);
        signal.throwIfAborted();
        return messages;
      },
      convertToLlm: (messages) => messages.filter((m) => m.role === "user"),
      finishTurn: () => ({ action: "end" }),
    },
    (event) => {
      if (
        event.type === "message_update" &&
        event.assistantMessageEvent.type === "text_delta" &&
        !signal.aborted
      )
        hooks.update(event.assistantMessageEvent.delta);
    },
    signal,
    (_, ctx) => {
      const user = ctx.messages.at(-1);
      if (
        requested ||
        user?.role !== "user" ||
        typeof user.content !== "string" ||
        signal.aborted
      )
        throw "cancelled";
      requested = true;
      const stream = new AssistantMessageEventStream();
      const base: AssistantMessage = {
        role: "assistant",
        api: model.api,
        model: model.id,
        provider: model.provider,
        content: [],
        stopReason: "stop",
        usage: { ...cost, cost: { ...cost, total: 0 }, totalTokens: 0 },
        timestamp: Date.now(),
      };
      const message = (text: string): AssistantMessage => ({
        ...base,
        content: [{ type: "text", text }],
      });
      let partial = "";
      stream.push({ type: "start", partial: base });
      stream.push({
        type: "text_start",
        contentIndex: 0,
        partial: message(""),
      });
      void hooks
        .request(user.content, (delta) => {
          if (signal.aborted) return;
          partial += delta;
          stream.push({
            type: "text_delta",
            contentIndex: 0,
            delta,
            partial: message(partial),
          });
        })
        .then((answer) => {
          if (signal.aborted) throw "cancelled";
          if (!answer.trim()) throw "streamError";
          const final = message(answer);
          stream.push({
            type: "text_end",
            contentIndex: 0,
            content: answer,
            partial: final,
          });
          stream.push({ type: "done", reason: "stop", message: final });
        })
        .catch((error) => {
          failure = error;
          const reason = signal.aborted ? "aborted" : "error";
          stream.push({
            type: "error",
            reason,
            error: { ...base, stopReason: reason },
          });
        });
      return stream;
    },
  );
  if (failure) throw failure;
  const last = messages.at(-1);
  if (
    last?.role !== "assistant" ||
    last.stopReason !== "stop" ||
    last.content[0]?.type !== "text"
  )
    throw "streamError";
  return last.content[0].text;
}
