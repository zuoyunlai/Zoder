import { beforeEach, describe, expect, it } from "vitest";
import {
  createProject,
  loadProjects,
  projectForPath,
  saveProjects,
} from "./projects";

describe("projects", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("creates a project from a path with a derived name", () => {
    const project = createProject("\\\\?\\G:\\work\\demo");
    expect(project.path).toBe("G:\\work\\demo");
    expect(project.name).toBe("demo");
  });

  it("round-trips projects and normalizes paths", () => {
    const project = createProject("C:\\work\\app", "My App");
    saveProjects([{ ...project, path: "\\\\?\\C:\\work\\app" }]);
    const loaded = loadProjects();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].name).toBe("My App");
    expect(loaded[0].path).toBe("C:\\work\\app");
  });

  it("finds a project by normalized path", () => {
    const project = createProject("C:\\work\\app");
    expect(projectForPath([project], "\\\\?\\C:\\work\\app")?.id).toBe(project.id);
    expect(projectForPath([project], "C:\\other")).toBeUndefined();
  });

  it("finds a project across case and trailing separators", () => {
    const project = createProject("C:\\Work\\App");
    expect(projectForPath([project], "c:/work/app/")?.id).toBe(project.id);
  });
});
