import { invoke, isTauri } from "@tauri-apps/api/core";

export type WorkspaceTrust = "trusted" | "untrusted";

export interface TrustEntry {
  path: string;
  trust: WorkspaceTrust;
}

export async function getWorkspaceTrust(
  workspace: string,
): Promise<WorkspaceTrust | null> {
  if (!isTauri()) return null;
  const status = await invoke<unknown>("workspace_trust_status", { workspace });
  return status === "trusted" || status === "untrusted" ? status : null;
}

export async function setWorkspaceTrust(
  workspace: string,
  trusted: boolean,
): Promise<void> {
  if (!isTauri()) return;
  await invoke("set_workspace_trust", { workspace, trusted });
}

export async function listWorkspaceTrust(): Promise<TrustEntry[]> {
  if (!isTauri()) return [];
  return invoke<TrustEntry[]>("list_workspace_trust");
}
