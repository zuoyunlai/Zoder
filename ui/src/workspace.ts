export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

const STORAGE_KEY = "rustcode.workspace";

export function loadWorkspace(fallback: string): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? fallback;
  } catch {
    return fallback;
  }
}

export function saveWorkspace(path: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, path);
  } catch {
    // Storage may be unavailable; the in-memory workspace still works.
  }
}

export function workspaceName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
