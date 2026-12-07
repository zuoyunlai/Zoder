import { invoke } from "@tauri-apps/api/core";

export interface LogFile {
  name: string;
  size: number;
  day: number;
}

export function listLogs(): Promise<LogFile[]> {
  return invoke<LogFile[]>("list_logs");
}

export function readLog(name: string, maxBytes = 200_000): Promise<string> {
  return invoke<string>("read_log", { name, maxBytes });
}

export function clearLogs(): Promise<number> {
  return invoke<number>("clear_logs");
}

export function formatLogSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
