import { isTauri } from "@tauri-apps/api/core";

export function isDesktop(): boolean {
  return typeof window !== "undefined" && isTauri();
}

export function errorCode(error: unknown): string | undefined {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}
