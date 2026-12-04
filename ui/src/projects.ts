import { normalizeWorkspacePath, workspaceName } from "./workspace";

export interface Project {
  id: string;
  name: string;
  path: string;
}

const STORAGE_KEY = "rustcode.projects";

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function createProject(path: string, name?: string): Project {
  const normalized = normalizeWorkspacePath(path);
  return {
    id: newId(),
    name: name?.trim() || workspaceName(normalized),
    path: normalized,
  };
}

export function projectForPath(
  projects: Project[],
  path: string,
): Project | undefined {
  const normalized = normalizeWorkspacePath(path);
  return projects.find(
    (project) => normalizeWorkspacePath(project.path) === normalized,
  );
}

export function loadProjects(): Project[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is Project =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as Project).id === "string" &&
          typeof (item as Project).name === "string" &&
          typeof (item as Project).path === "string",
      )
      .map((project) => ({
        ...project,
        path: normalizeWorkspacePath(project.path),
      }));
  } catch {
    return [];
  }
}

export function saveProjects(projects: Project[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(projects));
  } catch {
    // Storage may be unavailable; the in-memory list still works.
  }
}
