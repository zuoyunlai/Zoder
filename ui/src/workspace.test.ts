import { beforeEach, describe, expect, it } from "vitest";
import {
  archivedWorkspaceKeys,
  canonicalWorkspaceKey,
  loadWorkspace,
  normalizeWorkspacePath,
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
