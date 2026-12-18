import { invoke } from "@tauri-apps/api/core";

export type Material = {
  id: string;
  name: string;
  kind: "text" | "png" | "jpeg" | "pdf";
  size: number;
  vault?: boolean;
  searchable?: boolean;
};

export const catalog = () => invoke<Material[]>("list_materials");

export const readMaterial = (id: string) =>
  invoke<string>("read_material", { id });

export const removeMaterial = (id: string) =>
  invoke<void>("remove_material", { id });

export const indexAttachment = (id: string) =>
  invoke<void>("index_attachment", { id });

export const importUrl = (url: string) =>
  invoke<{ id: string; name: string }>("import_url", { url });
