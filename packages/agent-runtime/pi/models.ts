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
export const catalogPresets: Record<Provider, string[]> = {
  deepseek: ["deepseek-chat", "deepseek-reasoner", "deepseek-flash"],
  openai: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini"],
  ollama: ["qwen2.5:7b", "qwen2.5:14b", "llama3.2"],
  custom: [],
  demo: [],
};
export type Provider = keyof typeof presets;
export type Profile = {
  provider: Provider;
  model: string;
  base: string;
  models?: string[];
  autoRefs?: boolean;
  autoWiki?: boolean;
};
export type ProviderEntry = {
  id: string;
  name: string;
  provider: Provider;
  base: string;
  model: string;
  models: string[];
  autoRefs?: boolean;
  autoWiki?: boolean;
};
const ENTRIES_KEY = "model.entries";
export function inferProviderKind(base: string): Provider {
  const clean = base.trim().replace(/\/+$/, "");
  if (clean === presets.ollama.base) return "ollama";
  if (clean === presets.openai.base) return "openai";
  if (clean === presets.deepseek.base) return "deepseek";
  return "custom";
}
function defaultEntryName(provider: Provider): string {
  if (provider === "deepseek") return "DeepSeek";
  if (provider === "openai") return "OpenAI";
  if (provider === "ollama") return "Ollama";
  if (provider === "demo") return "Demo";
  return "Custom";
}
export function loadProviderEntries(): ProviderEntry[] {
  const saved = localStorage.getItem(ENTRIES_KEY);
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.filter(
          (item): item is ProviderEntry =>
            !!item &&
            typeof item.id === "string" &&
            typeof item.name === "string" &&
            typeof item.provider === "string" &&
            Object.hasOwn(presets, item.provider) &&
            typeof item.base === "string" &&
            typeof item.model === "string",
        ).map((item) => ({
          ...item,
          models: mergeModels(item.provider, item.model, item.models),
        }));
      }
    } catch {
      // fall through to single active entry
    }
  }
  const active = useModel.getState().profile;
  return [
    {
      id: `${active.provider}-default`,
      name: defaultEntryName(active.provider),
      provider: active.provider,
      base: active.base,
      model: active.model,
      models: mergeModels(active.provider, active.model, active.models),
      autoRefs: !!active.autoRefs,
      autoWiki: !!active.autoWiki,
    },
  ];
}
export function saveProviderEntries(entries: ProviderEntry[]) {
  localStorage.setItem(ENTRIES_KEY, JSON.stringify(entries));
}
export function accountKey(profile: Pick<Profile, "provider" | "base">): string {
  return `${profile.provider}/${profile.base.trim().replace(/\/+$/, "")}`;
}
export async function memoryExtractionPermission(enabled?: boolean) {
  if (!isTauri()) return false;
  return invoke<boolean>("memory_extraction_permission", {
    enabled: enabled ?? null,
  });
}
export async function listSavedAccounts(): Promise<string[]> {
  if (!isTauri()) return [];
  try {
    const list = await invoke<string[]>("list_saved_accounts");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function mergeModels(_provider: Provider, current: string, saved?: unknown): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (value: unknown) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  if (Array.isArray(saved)) {
    for (const id of saved) push(id);
  }
  push(current);
  return out;
}
export const automaticLookup = (profile: Profile) =>
  profile.provider === "ollama" || !!profile.autoRefs;
export function loadProfile(provider: Provider): Profile {
  const saved = localStorage.getItem("model." + provider);
  const defaults = presets[provider];
  if (!saved) {
    return {
      provider,
      ...defaults,
      autoRefs: provider !== "demo",
      autoWiki: provider !== "demo",
      models: mergeModels(provider, defaults.model),
    };
  }
  const { base, model, models, autoRefs, autoWiki } = JSON.parse(saved);
  const cleanModel = typeof model === "string" ? model : defaults.model;
  return {
    provider,
    model: cleanModel,
    models: mergeModels(provider, cleanModel, models),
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
  const cleanBase = base.trim().replace(/\/+$/, "");
  const cleanModel = model.trim();
  const payload = {
    provider,
    base: cleanBase,
    model: cleanModel,
    autoRefs: !!profile.autoRefs,
    autoWiki: !!profile.autoWiki,
  };
  const stored: Profile = {
    ...payload,
    models: mergeModels(provider, cleanModel, profile.models),
  };
  if (provider !== "demo")
    await invoke("configure_model", {
      profile: payload,
      key: key.trim() || null,
      forget,
    });
  if (!forget) {
    localStorage.setItem("model." + provider, JSON.stringify(stored));
    localStorage.setItem("provider", provider);
    useModel.setState({ profile: stored });
  }
}

export type PreviewSentRef =
  | {
      kind: "memory";
      id: string;
      scopeId: string;
      category: string;
      version: number;
    }
  | {
      kind: "trip";
      id: string;
      scopeId: string;
      version: number;
    }
  | {
      kind: "wiki";
      title: string;
      version: number | null;
      sources?: string[];
    };

export type Preview = {
  extraction?: boolean;
  id: string;
  local: boolean;
  destination: string;
  sent?: PreviewSentRef[];
  retrieval?: {
    found: number;
    read: number;
    added_references: number;
    stop_reason: string;
  };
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
  noRecord?: boolean;
  controller: AbortController;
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
