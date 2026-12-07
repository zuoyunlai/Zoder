import { invoke, isTauri } from "@tauri-apps/api/core";

export interface PreviewTarget {
  url: string;
  port: number;
  ticket: string;
}

const LOCAL_URL =
  /\bhttps?:\/\/(?:localhost|127\.0\.0\.1):(\d{1,5})\b[^\s"'<>)]*/i;

export function detectLocalPreviewUrl(
  text: string,
): { url: string; port: number } | null {
  const match = text.match(LOCAL_URL);
  if (!match) return null;
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return { url: match[0], port };
}

export async function openPreview(port: number): Promise<PreviewTarget | null> {
  if (!isTauri()) return null;
  return invoke<PreviewTarget>("preview_open", { port });
}

export async function closePreview(): Promise<void> {
  if (!isTauri()) return;
  await invoke("preview_close");
}

export async function previewStatus(): Promise<PreviewTarget | null> {
  if (!isTauri()) return null;
  return invoke<PreviewTarget | null>("preview_status");
}
