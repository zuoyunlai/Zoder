import { invoke, isTauri } from "@tauri-apps/api/core";
import { logError } from "./log";
import { createVersionedStorage } from "./settings/schema";

/**
 * Synchronizes the Rust-side active workspace root (audit S11). Local file
 * commands reject a renderer-supplied root that differs from this value; a
 * failed sync is logged and the command path fails closed on its own.
 */
export async function setActiveWorkspace(
  workspace: string | null,
): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke("workspace_set_active", { workspace });
  } catch (error) {
    logError("set-active-workspace", error);
  }
}

export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

/**
 * One directory listing plus whether the backend had to stop early.
 *
 * The remote listing (`remote_fs::RemoteListing`) caps at 500 entries and reports
 * `truncated` rather than trimming silently, so the tree's data source has to carry
 * the flag; the local command has no cap of that kind and always reports `false`.
 */
export interface DirListing {
  entries: DirEntry[];
  truncated: boolean;
}

/** Unscoped legacy keys are the bundled backend's namespace (FR-010). */
export const BUNDLED_BACKEND_ID = "bundled";

const STORAGE_KEY = "zoder.workspace";
const ARCHIVED_KEY = "zoder.archivedWorkspaces";
const LAST_SESSIONS_KEY = "zoder.lastSessions";

function scopedKey(key: string, backendId?: string): string {
  const scope = backendId || BUNDLED_BACKEND_ID;
  // Backend ids are `[a-z0-9._-]` and never "bundled", so a suffixed key can
  // never collide with the bundled namespace.
  return scope === BUNDLED_BACKEND_ID ? key : `${key}:${scope}`;
}

export function normalizeWorkspacePath(
  path: string,
  scope: "local" | "remote" = "local",
): string {
  if (scope === "remote") {
    return path;
  }
  if (path.startsWith("\\\\?\\UNC\\")) {
    return `\\\\${path.slice(8)}`;
  }
  if (path.startsWith("\\\\?\\")) {
    return path.slice(4);
  }
  return path;
}

export function canonicalWorkspaceKey(
  path: string,
  scope: "local" | "remote" = "local",
): string {
  if (scope === "remote") {
    return path;
  }
  const normalized = normalizeWorkspacePath(path, scope)
    .replace(/\//g, "\\")
    .toLowerCase();
  const stripped = normalized.replace(/\\+$/, "");
  if (!stripped) return "\\";
  if (/^[a-z]:$/.test(stripped)) return `${stripped}\\`;
  return stripped;
}

export function archivedWorkspaceKeys(
  paths: string[],
  scope: "local" | "remote" = "local",
): Set<string> {
  return new Set(paths.map((path) => canonicalWorkspaceKey(path, scope)));
}

function parseStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((path): path is string => typeof path === "string");
}

function archivedStorage(backendId?: string) {
  return createVersionedStorage({
    key: scopedKey(ARCHIVED_KEY, backendId),
    version: 1,
    empty: (): string[] => [],
    parse: parseStringArray,
  });
}

function workspaceStorage(backendId?: string) {
  return createVersionedStorage({
    key: scopedKey(STORAGE_KEY, backendId),
    version: 1,
    empty: () => "",
    parse: (value) => (typeof value === "string" ? value : undefined),
  });
}

export function loadArchivedWorkspaces(
  backendId?: string,
  scope: "local" | "remote" = "local",
): string[] {
  return archivedStorage(backendId)
    .load()
    .filter((path) => typeof path === "string")
    .map((path) => normalizeWorkspacePath(path, scope));
}

export function saveArchivedWorkspaces(
  paths: string[],
  backendId?: string,
  scope: "local" | "remote" = "local",
): void {
  archivedStorage(backendId).save(
    paths.map((path) => normalizeWorkspacePath(path, scope)),
  );
}

export function loadWorkspace(
  fallback: string,
  backendId?: string,
  scope: "local" | "remote" = "local",
): string {
  return normalizeWorkspacePath(
    workspaceStorage(backendId).load() || fallback,
    scope,
  );
}

export function saveWorkspace(
  path: string,
  backendId?: string,
  scope: "local" | "remote" = "local",
): void {
  workspaceStorage(backendId).save(normalizeWorkspacePath(path, scope));
}

export function workspaceName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function parseLastSessions(
  value: unknown,
): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") result[key] = item;
  }
  return result;
}

function lastSessionsStorage(backendId?: string) {
  return createVersionedStorage({
    key: scopedKey(LAST_SESSIONS_KEY, backendId),
    version: 1,
    empty: (): Record<string, string> => ({}),
    parse: parseLastSessions,
  });
}

function loadLastSessions(backendId?: string): Record<string, string> {
  return lastSessionsStorage(backendId).load();
}

function saveLastSessions(
  map: Record<string, string>,
  backendId?: string,
): void {
  lastSessionsStorage(backendId).save(map);
}

export function loadLastSession(
  workspace: string,
  backendId?: string,
  scope: "local" | "remote" = "local",
): string | null {
  const map = loadLastSessions(backendId);
  const key = canonicalWorkspaceKey(workspace, scope);
  if (map[key]) return map[key];
  const legacy = Object.keys(map).find(
    (stored) => canonicalWorkspaceKey(stored, scope) === key,
  );
  if (!legacy) return null;
  map[key] = map[legacy];
  delete map[legacy];
  saveLastSessions(map, backendId);
  return map[key];
}

export function saveLastSession(
  workspace: string,
  sessionId: string,
  backendId?: string,
  scope: "local" | "remote" = "local",
): void {
  const map = loadLastSessions(backendId);
  map[canonicalWorkspaceKey(workspace, scope)] = sessionId;
  saveLastSessions(map, backendId);
}

export function forgetLastSession(sessionId: string, backendId?: string): void {
  const map = loadLastSessions(backendId);
  let changed = false;
  for (const key of Object.keys(map)) {
    if (map[key] === sessionId) {
      delete map[key];
      changed = true;
    }
  }
  if (changed) saveLastSessions(map, backendId);
}
