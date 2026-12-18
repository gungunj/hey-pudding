import { invoke, isTauri } from "@tauri-apps/api/core";
import { create } from "zustand";
import type { Reference } from "@agent-runtime/context/references";

export const presets = {
  ollama: { base: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
  openai: { base: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
  deepseek: { base: "https://api.deepseek.com", model: "deepseek-flash" },
  custom: { base: "", model: "" },
  demo: { base: "", model: "" },
};
export type Provider = keyof typeof presets;
export type Profile = {
  provider: Provider;
  model: string;
  base: string;
  sessionOnly?: boolean;
  autoRefs?: boolean;
  autoWiki?: boolean;
};
export const automaticLookup = (profile: Profile) =>
  profile.provider === "ollama" || !!profile.autoRefs;
export function loadProfile(provider: Provider): Profile {
  const saved = localStorage.getItem("model." + provider);
  const defaults = presets[provider];
  if (!saved) return { provider, ...defaults };
  const { base, model, sessionOnly, autoRefs, autoWiki } = JSON.parse(saved);
  return {
    provider,
    model,
    sessionOnly: sessionOnly === true,
    autoRefs: autoRefs === true,
    autoWiki: autoWiki === true,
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
    sessionOnly: !!profile.sessionOnly,
    autoRefs: !!profile.autoRefs,
    autoWiki: !!profile.autoWiki,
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

export type Preview = {
  id: string;
  local: boolean;
  destination: string;
  request: {
    messages: { role: "system" | "user" | "assistant"; content: string }[];
  };
};
export type Run = {
  id: string;
  chatId: number;
  question: string;
  answer: string;
  model: string;
  preview?: Preview;
  controller: AbortController;
  approve?: () => Promise<void>;
  lookupFailed?: boolean;
  references: Reference[];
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
