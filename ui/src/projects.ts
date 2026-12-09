import { canonicalWorkspaceKey, normalizeWorkspacePath, workspaceName } from "./workspace";
import { createVersionedStorage } from "./settings/schema";

export interface Project {
  id: string;
  name: string;
  path: string;
}

const STORAGE_KEY = "zoder.projects";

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
  const key = canonicalWorkspaceKey(path);
  return projects.find(
    (project) => canonicalWorkspaceKey(project.path) === key,
  );
}

function parseProjects(value: unknown): Project[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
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
}

const storage = createVersionedStorage({
  key: STORAGE_KEY,
  version: 1,
  empty: () => [],
  parse: parseProjects,
});

export function loadProjects(): Project[] {
  return storage.load();
}

export function saveProjects(projects: Project[]): void {
  storage.save(projects);
}
