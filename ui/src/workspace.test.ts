import { beforeEach, describe, expect, it } from "vitest";
import {
  archivedWorkspaceKeys,
  canonicalWorkspaceKey,
  loadLastSession,
  loadWorkspace,
  normalizeWorkspacePath,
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
