import { invoke, isTauri } from "@tauri-apps/api/core";
import { logWarn } from "./log";

export type DiagnosticSeverity = "error" | "warning" | "info" | "hint";

export interface LspDiagnostic {
  line: number;
  column: number;
  severity: DiagnosticSeverity;
  message: string;
  source?: string | null;
}

export interface LspDiagnostics {
  available: boolean;
  server: string | null;
  diagnostics: LspDiagnostic[];
}

const EMPTY: LspDiagnostics = { available: false, server: null, diagnostics: [] };

const DIAGNOSTIC_SOURCE =
  /\.(rs|mts|cts|ts|tsx|js|jsx|mjs|cjs|py|pyi|go)$/i;

export function isDiagnosticsSource(path: string): boolean {
  return DIAGNOSTIC_SOURCE.test(path);
}

export async function invalidateLspCache(): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke("lsp_invalidate_cache");
  } catch (error) {
    logWarn("lsp", error);
  }
}

export async function fileDiagnostics(
  workspace: string,
  relative: string,
  timeoutMs?: number,
  force?: boolean,
): Promise<LspDiagnostics> {
  if (!isTauri() || !workspace || !relative) return EMPTY;
  try {
    return await invoke<LspDiagnostics>("lsp_diagnostics", {
      workspace,
      path: relative,
      timeoutMs,
      force: force === true,
    });
  } catch (error) {
    logWarn("lsp", error);
    return EMPTY;
  }
}
