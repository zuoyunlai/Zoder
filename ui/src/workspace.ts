import { createVersionedStorage } from "./settings/schema";

export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

const STORAGE_KEY = "zoder.workspace";
const ARCHIVED_KEY = "zoder.archivedWorkspaces";
const LAST_SESSIONS_KEY = "zoder.lastSessions";

export function normalizeWorkspacePath(path: string): string {
  if (path.startsWith("\\\\?\\UNC\\")) {
    return `\\\\${path.slice(8)}`;
  }
  if (path.startsWith("\\\\?\\")) {
    return path.slice(4);
  }
  return path;
}

export function canonicalWorkspaceKey(path: string): string {
  const normalized = normalizeWorkspacePath(path)
    .replace(/\//g, "\\")
    .toLowerCase();
  const stripped = normalized.replace(/\\+$/, "");
  if (!stripped) return "\\";
  if (/^[a-z]:$/.test(stripped)) return `${stripped}\\`;
  return stripped;
}

export function archivedWorkspaceKeys(paths: string[]): Set<string> {
  return new Set(paths.map(canonicalWorkspaceKey));
}

function parseStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((path): path is string => typeof path === "string");
}

const archivedStorage = createVersionedStorage({
  key: ARCHIVED_KEY,
  version: 1,
  empty: () => [],
  parse: parseStringArray,
});

const workspaceStorage = createVersionedStorage({
  key: STORAGE_KEY,
  version: 1,
  empty: () => "",
  parse: (value) => (typeof value === "string" ? value : undefined),
});

export function loadArchivedWorkspaces(): string[] {
  return archivedStorage
    .load()
    .filter((path) => typeof path === "string")
    .map(normalizeWorkspacePath);
}

export function saveArchivedWorkspaces(paths: string[]): void {
  archivedStorage.save(paths);
}

export function loadWorkspace(fallback: string): string {
  return normalizeWorkspacePath(workspaceStorage.load() || fallback);
}

export function saveWorkspace(path: string): void {
  workspaceStorage.save(normalizeWorkspacePath(path));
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

const lastSessionsStorage = createVersionedStorage({
  key: LAST_SESSIONS_KEY,
  version: 1,
  empty: () => ({}),
  parse: parseLastSessions,
});

function loadLastSessions(): Record<string, string> {
  return lastSessionsStorage.load();
}

function saveLastSessions(map: Record<string, string>): void {
  lastSessionsStorage.save(map);
}

export function loadLastSession(workspace: string): string | null {
  const map = loadLastSessions();
  const key = canonicalWorkspaceKey(workspace);
  if (map[key]) return map[key];
  const legacy = Object.keys(map).find(
    (stored) => canonicalWorkspaceKey(stored) === key,
  );
  if (!legacy) return null;
  map[key] = map[legacy];
  delete map[legacy];
  saveLastSessions(map);
  return map[key];
}

export function saveLastSession(workspace: string, sessionId: string): void {
  const map = loadLastSessions();
  map[canonicalWorkspaceKey(workspace)] = sessionId;
  saveLastSessions(map);
}

export function forgetLastSession(sessionId: string): void {
  const map = loadLastSessions();
  let changed = false;
  for (const key of Object.keys(map)) {
    if (map[key] === sessionId) {
      delete map[key];
      changed = true;
    }
  }
  if (changed) saveLastSessions(map);
}
