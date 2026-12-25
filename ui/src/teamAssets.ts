import { invoke } from "@tauri-apps/api/core";

export interface TeamAssetPlanItem {
  path: string;
  status: "added" | "replaced" | "conflict" | "skipped";
  reason?: string | null;
}

export interface TeamMcpPlanItem {
  serverId: string;
  name: string;
  status: "added" | "skipped";
}

export interface TeamAssetsPlan {
  assets: TeamAssetPlanItem[];
  mcp: TeamMcpPlanItem[];
}

export interface TeamAssetsApplyResult {
  written: number;
  replaced: number;
  skipped: number;
  backedUp: number;
  mcpAdded: number;
  mcpSkipped: number;
}

export function exportTeamAssets(workspace: string): Promise<string> {
  return invoke<string>("team_assets_export", { workspace });
}

export function planTeamAssets(
  workspace: string,
  bundle: string,
): Promise<TeamAssetsPlan> {
  return invoke<TeamAssetsPlan>("team_assets_import_plan", {
    workspace,
    bundle,
  });
}

export function applyTeamAssets(
  workspace: string,
  bundle: string,
  overwrite: string[],
): Promise<TeamAssetsApplyResult> {
  return invoke<TeamAssetsApplyResult>("team_assets_import_apply", {
    workspace,
    bundle,
    overwrite,
  });
}
