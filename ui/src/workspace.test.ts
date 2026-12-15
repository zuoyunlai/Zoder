import { beforeEach, describe, expect, it } from "vitest";
import {
  archivedWorkspaceKeys,
  canonicalWorkspaceKey,
  forgetLastSession,
  loadArchivedWorkspaces,
  loadLastSession,
  loadWorkspace,
  normalizeWorkspacePath,
  saveArchivedWorkspaces,
  saveLastSession,
  saveWorkspace,
} from "./workspace";

describe("workspace storage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("builds one identity key for mixed separators and case", () => {
    expect(canonicalWorkspaceKey("C:/work/old")).toBe(
      canonicalWorkspaceKey("C:\\WORK\\OLD"),
    );
    expect(canonicalWorkspaceKey("\\\\?\\C:\\work")).toBe(
      canonicalWorkspaceKey("C:\\work"),
    );
    expect(canonicalWorkspaceKey("C:\\work\\")).toBe(
      canonicalWorkspaceKey("c:\\WORK"),
    );
  });

  it("remembers the last session across path spellings", () => {
    saveLastSession("C:\\Work\\Demo\\", "s1");
    expect(loadLastSession("c:/work/demo")).toBe("s1");
  });

  it("migrates a legacy last-session key to the canonical spelling", () => {
    window.localStorage.setItem(
      "zoder.lastSessions",
      JSON.stringify({ version: 1, value: { "C:\\Work": "s1" } }),
    );

    expect(loadLastSession("c:\\work")).toBe("s1");
    expect(
      JSON.parse(window.localStorage.getItem("zoder.lastSessions") ?? "").value,
    ).toEqual({ "c:\\work": "s1" });
  });

  it("deduplicates archived workspace keys across spellings", () => {
    const keys = archivedWorkspaceKeys(["C:\\work\\old", "c:/work/old"]);
    expect(keys.size).toBe(1);
    expect(keys.has(canonicalWorkspaceKey("C:\\WORK\\OLD"))).toBe(true);
  });

  it("returns the fallback when nothing is stored", () => {
    expect(loadWorkspace("C:\\fallback")).toBe("C:\\fallback");
  });

  it("round-trips a workspace path", () => {
    saveWorkspace("D:\\projects\\demo");
    expect(loadWorkspace("C:\\fallback")).toBe("D:\\projects\\demo");
  });

  it("normalizes Windows verbatim prefixes", () => {
    saveWorkspace("\\\\?\\C:\\work");
    expect(loadWorkspace("C:\\fallback")).toBe("C:\\work");
    expect(normalizeWorkspacePath("\\\\?\\UNC\\server\\share")).toBe(
      "\\\\server\\share",
    );
  });
});

describe("per-backend workspace storage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps bundled and external workspaces apart", () => {
    saveWorkspace("D:\\alpha-project", "alpha");

    expect(loadWorkspace("C:\\fallback")).toBe("C:\\fallback");
    expect(loadWorkspace("C:\\fallback", "alpha")).toBe("D:\\alpha-project");
    expect(window.localStorage.getItem("zoder.workspace:alpha")).not.toBeNull();
    expect(window.localStorage.getItem("zoder.workspace")).toBeNull();

    saveWorkspace("E:\\bundled-project");

    expect(loadWorkspace("C:\\fallback")).toBe("E:\\bundled-project");
    expect(loadWorkspace("C:\\fallback", "alpha")).toBe("D:\\alpha-project");
    expect(loadWorkspace("C:\\fallback", "bundled")).toBe("E:\\bundled-project");
  });

  it("keeps last sessions per backend and forgets only its own", () => {
    saveLastSession("C:\\work", "shared", "alpha");
    saveLastSession("D:\\other", "alpha-other", "alpha");
    saveLastSession("C:\\work", "bundled-session");

    expect(loadLastSession("C:\\work", "alpha")).toBe("shared");
    expect(loadLastSession("D:\\other", "alpha")).toBe("alpha-other");
    expect(loadLastSession("C:\\work")).toBe("bundled-session");
    expect(loadLastSession("D:\\other")).toBeNull();
    expect(loadLastSession("C:\\work", "beta")).toBeNull();

    forgetLastSession("shared", "alpha");

    expect(loadLastSession("C:\\work", "alpha")).toBeNull();
    expect(loadLastSession("D:\\other", "alpha")).toBe("alpha-other");
    expect(loadLastSession("C:\\work")).toBe("bundled-session");
  });

  it("resolves a legacy unscoped last-session map for bundled only", () => {
    window.localStorage.setItem(
      "zoder.lastSessions",
      JSON.stringify({ version: 1, value: { "C:\\Work": "s1" } }),
    );

    expect(loadLastSession("c:\\work")).toBe("s1");
    expect(loadLastSession("c:\\work", "bundled")).toBe("s1");
    expect(loadLastSession("c:\\work", "alpha")).toBeNull();
  });

  it("keeps archived workspaces per backend namespace", () => {
    saveArchivedWorkspaces(["C:\\alpha"]);
    saveArchivedWorkspaces(["D:\\beta"], "beta");

    expect(loadArchivedWorkspaces()).toEqual(["C:\\alpha"]);
    expect(loadArchivedWorkspaces("beta")).toEqual(["D:\\beta"]);
    expect(loadArchivedWorkspaces("alpha")).toEqual([]);
    expect(window.localStorage.getItem("zoder.archivedWorkspaces:beta")).not.toBeNull();
  });

  it("normalizes archived paths with the given scope before saving and loading", () => {
    saveArchivedWorkspaces(["\\\\?\\C:\\work"], "alpha");
    expect(
      JSON.parse(
        window.localStorage.getItem("zoder.archivedWorkspaces:alpha") ?? "",
      ).value,
    ).toEqual(["C:\\work"]);
    expect(loadArchivedWorkspaces("alpha")).toEqual(["C:\\work"]);

    saveArchivedWorkspaces(["/srv/Proj/"], "remote-a", "remote");
    expect(loadArchivedWorkspaces("remote-a", "remote")).toEqual(["/srv/Proj/"]);
    expect(loadArchivedWorkspaces("remote-a", "remote")).not.toContain(
      "\\srv\\proj\\",
    );
  });
});

/**
 * The remote branch of `canonicalWorkspaceKey` is what keeps two POSIX paths that differ
 * only by Windows-style case or separators apart (TECH.md:108). It had no test at all:
 * every case above runs the default `local` scope.
 */
describe("canonicalWorkspaceKey under remote scope", () => {
  it("does not fold a remote path through the local rule", () => {
    expect(canonicalWorkspaceKey("/srv/Proj", "remote")).toBe("/srv/Proj");
    expect(canonicalWorkspaceKey("/srv/Proj", "local")).toBe("\\srv\\proj");
    expect(canonicalWorkspaceKey("/srv/Proj", "remote")).not.toBe(
      canonicalWorkspaceKey("/srv/Proj", "local"),
    );
  });

  it("keeps remote paths that differ by case or separator style distinct", () => {
    expect(canonicalWorkspaceKey("/srv/Proj", "remote")).not.toBe(
      canonicalWorkspaceKey("/srv/proj", "remote"),
    );
    expect(canonicalWorkspaceKey("/srv/proj/", "remote")).not.toBe(
      canonicalWorkspaceKey("/srv/proj", "remote"),
    );
    // The same spellings do collapse on the local side, which is the whole point of
    // branching on scope rather than normalizing everywhere.
    expect(canonicalWorkspaceKey("/srv/Proj", "local")).toBe(
      canonicalWorkspaceKey("/srv/proj", "local"),
    );
  });

  it("deduplicates remote archive keys only for byte-identical paths", () => {
    expect(archivedWorkspaceKeys(["/srv/proj", "/srv/proj"], "remote").size).toBe(1);
    expect(archivedWorkspaceKeys(["/srv/Proj", "/srv/proj"], "remote").size).toBe(2);
    expect(archivedWorkspaceKeys(["/srv/Proj", "/srv/proj"], "local").size).toBe(1);
  });
});
