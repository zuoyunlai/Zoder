import { invoke, isTauri } from "@tauri-apps/api/core";

export interface SnapshotPlanFile {
  path: string;
  status: "restore" | "merge" | "conflict";
  change: "modified" | "added" | "deleted";
}

export interface SnapshotPlan {
  checkpointId: string;
  files: SnapshotPlanFile[];
}

export interface UndoResult {
  restored: number;
  kept: number;
}

export async function checkpointTurn(
  workspace: string,
  sessionId: string,
): Promise<string | null> {
  if (!isTauri() || !workspace || !sessionId) return null;
  try {
    return await invoke<string | null>("snapshot_checkpoint", {
      workspace,
      sessionId,
    });
  } catch {
    return null;
  }
}

export async function finishTurn(
  workspace: string,
  sessionId: string,
  checkpointId: string,
): Promise<void> {
  if (!isTauri() || !workspace || !sessionId) return;
  try {
    await invoke("snapshot_finish", { workspace, sessionId, checkpointId });
  } catch {
    // Snapshot failures must never break the turn.
  }
}

export async function markSnapshotRaced(
  workspace: string,
  sessionId: string,
  checkpointId: string,
): Promise<void> {
  if (!isTauri() || !workspace || !sessionId) return;
  try {
    await invoke("snapshot_mark_raced", {
      workspace,
      sessionId,
      checkpointId,
    });
  } catch {
    // A raced snapshot only loses undo; the turn must not fail.
  }
}

export async function warmSnapshots(workspace: string): Promise<void> {
  if (!isTauri() || !workspace) return;
  try {
    await invoke("snapshot_warm", { workspace });
  } catch {
    // Warmup is opportunistic; the first checkpoint does the same work.
  }
}

export async function planUndo(
  workspace: string,
  sessionId: string,
  checkpointId?: string,
): Promise<SnapshotPlan> {
  return invoke<SnapshotPlan>("snapshot_plan_undo", {
    workspace,
    sessionId,
    ...(checkpointId ? { checkpointId } : {}),
  });
}

export async function undoSnapshot(
  workspace: string,
  sessionId: string,
  force: boolean,
  checkpointId?: string,
): Promise<UndoResult> {
  return invoke<UndoResult>("snapshot_undo", {
    workspace,
    sessionId,
    force,
    ...(checkpointId ? { checkpointId } : {}),
  });
}

export async function restoreOverwritten(
  workspace: string,
  checkpointId: string,
): Promise<number> {
  return invoke<number>("snapshot_restore_overwritten", {
    workspace,
    checkpointId,
  });
}

export async function snapshotsAvailable(workspace: string): Promise<boolean> {
  if (!isTauri() || !workspace) return false;
  try {
    const status = await invoke<{ available: boolean }>("snapshot_status", {
      workspace,
    });
    return Boolean(status?.available);
  } catch {
    return false;
  }
}
