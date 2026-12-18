import { invoke, isTauri } from "@tauri-apps/api/core";

export interface WorkspaceSymbol {
  name: string;
  kind: string;
  file: string;
  line: number;
  signature: string;
}

const SYMBOL_KIND_LABELS: Record<string, string> = {
  function: "函数",
  method: "方法",
  class: "类",
  interface: "接口",
  type: "类型",
  enum: "枚举",
  struct: "结构体",
  trait: "Trait",
  module: "模块",
  const: "常量",
  static: "静态",
  var: "变量",
  macro: "宏",
  impl: "实现",
};

export function symbolKindLabel(kind: string): string {
  return SYMBOL_KIND_LABELS[kind] ?? kind;
}

export async function indexWorkspaceSymbols(workspace: string): Promise<void> {
  if (!isTauri() || !workspace) return;
  await invoke("index_workspace", { workspace });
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

export async function updateWorkspaceFiles(
  workspace: string,
  paths: string[],
): Promise<void> {
  if (!isTauri() || !workspace) return;
  const [relative, ...relatives] = paths.filter(Boolean);
  if (!relative) return;
  await invoke(
    "update_workspace_file",
    relatives.length > 0
      ? { workspace, relative, relatives }
      : { workspace, relative },
  );
}

export async function updateWorkspaceFile(
  workspace: string,
  relative: string,
): Promise<void> {
  await updateWorkspaceFiles(workspace, [relative]);
}
