import { invoke, isTauri } from "@tauri-apps/api/core";

export interface WorkspaceSymbol {
  name: string;
  kind: string;
  file: string;
  line: number;
  signature: string;
}

export async function indexWorkspaceSymbols(
  workspace: string,
): Promise<WorkspaceSymbol[]> {
  if (!isTauri() || !workspace) return [];
  return invoke<WorkspaceSymbol[]>("index_workspace", { workspace });
}

export async function searchWorkspaceSymbols(
  workspace: string,
  query: string,
  limit = 40,
): Promise<WorkspaceSymbol[]> {
  if (!isTauri() || !workspace) return [];
  return invoke<WorkspaceSymbol[]>("search_symbols", {
    workspace,
    query,
    limit,
  });
}

export async function fileOutline(
  workspace: string,
  relative: string,
): Promise<WorkspaceSymbol[]> {
  if (!isTauri() || !workspace || !relative) return [];
  return invoke<WorkspaceSymbol[]>("file_outline", { workspace, relative });
}

export async function updateWorkspaceFile(
  workspace: string,
  relative: string,
): Promise<void> {
  if (!isTauri() || !workspace || !relative) return;
  await invoke("update_workspace_file", { workspace, relative });
}
