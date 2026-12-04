import { beforeEach, describe, expect, it } from "vitest";
import { loadWorkspace, normalizeWorkspacePath, saveWorkspace } from "./workspace";

describe("workspace storage", () => {
  beforeEach(() => {
    localStorage.clear();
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
