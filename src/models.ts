import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { create } from "zustand";
import { useSession } from "./session";

export const presets = {
  ollama: { base: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
  openai: { base: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
  deepseek: { base: "https://api.deepseek.com", model: "deepseek-flash" },
  custom: { base: "", model: "" },
  demo: { base: "", model: "" },
};
export type Provider = keyof typeof presets;
export type Profile = { provider: Provider; model: string; base: string };
export function loadProfile(provider: Provider): Profile {
  const saved = localStorage.getItem("model." + provider);
  const defaults = presets[provider];
  if (!saved) return { provider, ...defaults };
  const { base, model } = JSON.parse(saved);
  return {
    provider,
    model,
    base: provider === "custom" ? base : defaults.base,
  };
}
export async function saveProfile(
  profile: Profile,
  key: string,
  forget = false,
) {
  const { provider, base, model } = profile;
  const clean = {
    provider,
    base: base.trim().replace(/\/+$/, ""),
    model: model.trim(),
  };
  if (provider !== "demo")
    await invoke("configure_model", {
      profile: clean,
      key: key.trim() || null,
      forget,
    });
  if (!forget) {
    localStorage.setItem("model." + provider, JSON.stringify(clean));
    localStorage.setItem("provider", provider);
    useModel.setState({ profile: clean });
  }
}

type Preview = {
  id: string;
  local: boolean;
  destination: string;
  request: object;
};
type Run = {
  id: string;
  chatId: number;
  question: string;
  answer: string;
  model: string;
  preview?: Preview;
};
type ModelState = {
  profile: Profile;
  run?: Run;
  error?: { chatId: number; code: string };
};
const stored = localStorage.getItem("provider");
export const useModel = create<ModelState>(() => ({
  profile: loadProfile(
    !isTauri()
      ? "demo"
      : stored && Object.hasOwn(presets, stored)
        ? (stored as Provider)
        : "ollama",
  ),
}));
const current = (id: string) => useModel.getState().run?.id === id;
function fail(run: Run, error: unknown) {
  if (current(run.id))
    useModel.setState({
      run: undefined,
      error: {
        chatId: run.chatId,
        code: typeof error === "string" ? error : "connection",
      },
    });
}

export async function submitModel() {
  const { profile, run } = useModel.getState();
  const session = useSession.getState();
  const active = session.chats.find((c) => c.id === session.selected)!;
  const question = active.draft.trim();
  if (run || !question) return;
  useModel.setState({ error: undefined });
  session.expire();
  if (session.respondLocally()) return;
  if (profile.provider === "demo") {
    session.send();
    return;
  }
  const id = crypto.randomUUID();
  const next = {
    id,
    chatId: active.id,
    question,
    answer: "",
    model: profile.model,
  };
  useModel.setState({ run: next });
  try {
    const preview = await invoke<Preview>("prepare_turn", {
      id,
      profile,
      question,
      history: active.turns.filter((t) => t.model).slice(-6),
    });
    if (!current(id)) {
      void invoke("cancel_turn", { id });
      return;
    }
    if (preview.local) await generate(false);
    else useModel.setState({ run: { ...next, preview } });
  } catch (e) {
    fail(next, e);
  }
}
export async function generate(approved: boolean) {
  const run = useModel.getState().run;
  if (!run || approved !== Boolean(run.preview)) return;
  const { id, chatId, question, model } = run;
  useModel.setState({ run: { ...run, preview: undefined } });
  try {
    const channel = new Channel<string>();
    channel.onmessage = (part) =>
      useModel.setState((s) =>
        s.run?.id === id
          ? { run: { ...s.run, answer: s.run.answer + part } }
          : s,
      );
    const answer = await invoke<string>("run_turn", { id, approved, channel });
    if (!current(id)) return;
    useSession.getState().complete(chatId, { question, answer, model });
    useModel.setState({ run: undefined });
  } catch (e) {
    fail(run, e);
  }
}
export function stop() {
  const run = useModel.getState().run;
  if (!run) return;
  useModel.setState({ run: undefined });
  void invoke("cancel_turn", { id: run.id });
}
