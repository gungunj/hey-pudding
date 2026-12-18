import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export const native = isTauri();
export const win = native ? getCurrentWindow() : null;
export const pet = win?.label === "pet";
export const openSurface = (quick: boolean) =>
  invoke("open_surface", { quick });
