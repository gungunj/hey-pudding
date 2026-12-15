// Single-use Pi agent. The host owns credentials, approval, HTTP and cancellation.
// stdin: one JSON line, then raw SSE. stdout: one JSON event per line.
import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { stream } from "@earendil-works/pi-ai/api/openai-completions";
import type { Model } from "@earendil-works/pi-ai";
import { once } from "node:events";

type Plan = {
  model: string;
  provider: string;
  base: string;
  system: string;
  history: { question: string; answer: string }[];
  question: string;
};

async function send(event: object) {
  if (!process.stdout.write(JSON.stringify(event) + "\n"))
    await once(process.stdout, "drain");
}
const input = process.stdin[Symbol.asyncIterator]();
async function readPlan(): Promise<Plan> {
  const chunks: Buffer[] = [];
  // The host waits for our request before writing any response bytes.
  for (;;) {
    const { value, done } = await input.next();
    if (done) throw Error();
    chunks.push(value);
    if (value.at(-1) === 10)
      return JSON.parse(Buffer.concat(chunks).toString());
  }
}

async function run() {
  const plan = await readPlan();
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const model: Model<"openai-completions"> = {
    api: "openai-completions",
    provider: plan.provider,
    baseUrl: plan.base,
    id: plan.model,
    name: plan.model,
    reasoning: false,
    input: ["text"],
    cost,
    contextWindow: 8192,
    maxTokens: 2048,
    compat: {
      supportsUsageInStreaming: false,
      supportsFinishReason: true,
      supportsDeveloperRole: false,
      supportsStore: plan.provider === "openai",
    },
  };
  const messages: AgentMessage[] = [];
  for (const { question, answer } of plan.history) {
    messages.push(
      { role: "user", content: question, timestamp: 0 },
      {
        role: "assistant",
        content: [{ type: "text", text: answer }],
        timestamp: 0,
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
        stopReason: "stop",
      },
    );
  }
  let requested = false;
  const transport: typeof fetch = async (url, init) => {
    if (
      requested ||
      String(url) !== plan.base + "/chat/completions" ||
      init?.method?.toUpperCase() !== "POST" ||
      typeof init.body !== "string"
    )
      throw Error();
    requested = true;
    await send({ type: "request", body: JSON.parse(init.body) });
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { value, done } = await input.next();
        if (done) controller.close();
        else controller.enqueue(value);
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  };
  const agent = new Agent({
    initialState: { model, systemPrompt: plan.system, messages, tools: [] },
    identity: { attribution: null },
    streamFn: (_, context, options) =>
      stream(model, context, {
        signal: options?.signal,
        apiKey: "host-managed",
        maxRetries: 0,
        fetch: transport,
        cacheRetention: "none",
      }),
    beforeToolCall: async () => ({
      block: true,
      terminate: true,
      reason: "No tools granted",
    }),
    finishTurn: () => ({ action: "end" }),
  });
  agent.subscribe(async (event) => {
    if (
      event.type === "message_update" &&
      event.assistantMessageEvent.type === "text_delta"
    ) {
      await send({ type: "delta", text: event.assistantMessageEvent.delta });
    }
  });
  await agent.prompt({
    role: "user",
    content: plan.question,
    timestamp: Date.now(),
  });
  const last = agent.state.messages.at(-1);
  if (
    last?.role !== "assistant" ||
    last.stopReason !== "stop" ||
    last.content.some((block) => block.type === "toolCall")
  )
    throw Error();
  await send({ type: "done" });
}

run().then(
  () => process.exit(0),
  async () => {
    await send({ type: "error" });
    process.exit(1);
  },
);
