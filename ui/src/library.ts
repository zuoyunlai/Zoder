import { invoke } from "@tauri-apps/api/core";

export type LibraryPlanAction = "no-change" | "will-update" | "will-link" | "left-alone";

export interface LibraryPlanEntry {
  target: string;
  relativeFile: string;
  action: LibraryPlanAction;
  reason?: string;
}

export interface LibraryUpdatePlan {
  skill: string;
  canonicalHash: string;
  entries: LibraryPlanEntry[];
  digest: string;
}

export interface LibraryApplyOutcome {
  updated: number;
  linked: number;
  fallbackCopied: number;
  skipped: number;
}

export interface LibraryRemoveOutcome {
  removed: number;
  retainedModified: number;
}

export function listLibrarySkills(workspace: string): Promise<string[]> {
  return invoke<string[]>("library_list", { workspace });
}

export function planLibrarySkill(
  workspace: string,
  skill: string,
  junction = false,
): Promise<LibraryUpdatePlan> {
  return invoke<LibraryUpdatePlan>("library_plan", { workspace, skill, junction });
}

export function applyLibraryPlan(
  workspace: string,
  skill: string,
  digest: string,
  junction = false,
): Promise<LibraryApplyOutcome> {
  return invoke<LibraryApplyOutcome>("library_apply", { workspace, skill, digest, junction });
}

export function removeLibrarySkill(workspace: string, skill: string): Promise<LibraryRemoveOutcome> {
  return invoke<LibraryRemoveOutcome>("library_remove", { workspace, skill });
}

export interface LibraryProjectionBinding {
  hostId: string;
  backendId: string;
  workspaceId?: string;
  delivery: "copy" | "junction";
  state: "on" | "off";
}

export function listLibraryBindings(workspace: string): Promise<LibraryProjectionBinding[]> {
  return invoke<LibraryProjectionBinding[]>("library_bindings_list", { workspace });
}

export function setLibraryBinding(
  workspace: string,
  binding: LibraryProjectionBinding,
): Promise<LibraryProjectionBinding[]> {
  return invoke<LibraryProjectionBinding[]>("library_binding_set", { workspace, binding });
}

export function copyLibrarySkillRemote(
  workspace: string,
  skill: string,
  destination: string,
): Promise<string> {
  return invoke<string>("library_copy_remote", { workspace, skill, destination });
}
