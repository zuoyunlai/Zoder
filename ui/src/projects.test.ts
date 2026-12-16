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

  /**
   * `projectForPath` takes the scope so a live remote cwd is not folded through the
   * local rule; without that argument two remote projects differing only by case would
   * resolve to whichever comes first.
   */
  it("matches remote projects byte-for-byte under remote scope", () => {
    const upper = createProject("/srv/Proj", "Proj");
    const lower = createProject("/srv/proj", "proj");

    expect(projectForPath([upper, lower], "/srv/Proj", "remote")?.id).toBe(
      upper.id,
    );
    expect(projectForPath([upper, lower], "/srv/proj", "remote")?.id).toBe(
      lower.id,
    );
    expect(projectForPath([upper], "/srv/proj/", "remote")).toBeUndefined();
    // Same fixtures on the local side do collide, which is what the scope prevents.
    expect(projectForPath([upper, lower], "/srv/Proj")?.id).toBe(upper.id);
  });
});
