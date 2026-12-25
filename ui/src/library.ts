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

export async function listLibrarySkills(workspace: string): Promise<string[]> {
  const listed = await invoke<unknown>("library_list", { workspace });
  return Array.isArray(listed)
    ? listed.filter((item): item is string => typeof item === "string")
    : [];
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

export async function listLibraryBindings(
  workspace: string,
): Promise<LibraryProjectionBinding[]> {
  const listed = await invoke<unknown>("library_bindings_list", { workspace });
  return Array.isArray(listed) ? (listed as LibraryProjectionBinding[]) : [];
}

export async function setLibraryBinding(
  workspace: string,
  binding: LibraryProjectionBinding,
): Promise<LibraryProjectionBinding[]> {
  const saved = await invoke<unknown>("library_binding_set", {
    workspace,
    binding,
  });
  return Array.isArray(saved) ? (saved as LibraryProjectionBinding[]) : [];
}

export function copyLibrarySkillRemote(
  workspace: string,
  skill: string,
  destination: string,
): Promise<string> {
  return invoke<string>("library_copy_remote", { workspace, skill, destination });
}
