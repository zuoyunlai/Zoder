export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

const STORAGE_KEY = "zoder.workspace";
const ARCHIVED_KEY = "zoder.archivedWorkspaces";

export function normalizeWorkspacePath(path: string): string {
  if (path.startsWith("\\\\?\\UNC\\")) {
    return `\\\\${path.slice(8)}`;
  }
  if (path.startsWith("\\\\?\\")) {
    return path.slice(4);
  }
  return path;
}

export function loadArchivedWorkspaces(): string[] {
  try {
    const raw = localStorage.getItem(ARCHIVED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((path): path is string => typeof path === "string")
      .map(normalizeWorkspacePath);
  } catch {
    return [];
  }
}

export function saveArchivedWorkspaces(paths: string[]): void {
  try {
    localStorage.setItem(ARCHIVED_KEY, JSON.stringify(paths));
  } catch {
    // Storage may be unavailable; the in-memory list still works.
  }
}

export function loadWorkspace(fallback: string): string {
  try {
    return normalizeWorkspacePath(
      localStorage.getItem(STORAGE_KEY) ?? fallback,
    );
  } catch {
    return normalizeWorkspacePath(fallback);
  }
}

export function saveWorkspace(path: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, normalizeWorkspacePath(path));
  } catch {
    // Storage may be unavailable; the in-memory workspace still works.
  }
}

export function workspaceName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
