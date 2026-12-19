import { beforeEach, describe, expect, it } from "vitest";
import {
  FEATURE_DEFINITIONS,
  isFeatureEnabled,
  setFeatureEnabled,
} from "./features";

describe("feature flags", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps shipped features on and risky ones off by default", () => {
    expect(isFeatureEnabled("AttentionCenter")).toBe(true);
    expect(isFeatureEnabled("Dictation")).toBe(true);
    expect(isFeatureEnabled("SymbolIndex")).toBe(true);
    expect(isFeatureEnabled("LspDiagnostics")).toBe(false);
    expect(isFeatureEnabled("LocalControl")).toBe(true);
    // NFR-007: external backends stay hidden and inert until opted into.
    expect(isFeatureEnabled("ExternalBackend")).toBe(false);
    // NFR-007: remote workspace is hidden until opted into.
    expect(isFeatureEnabled("RemoteWorkspace")).toBe(false);
    expect(FEATURE_DEFINITIONS.length).toBeGreaterThan(0);
  });

  it("persists a toggle in a versioned envelope", () => {
    setFeatureEnabled("LocalControl", true);

    expect(isFeatureEnabled("LocalControl")).toBe(true);
    const stored = JSON.parse(
      localStorage.getItem("zoder.features") ?? "{}",
    );
    expect(stored.version).toBe(1);
    expect(stored.values.LocalControl).toBe(true);

    setFeatureEnabled("LocalControl", false);
    expect(isFeatureEnabled("LocalControl")).toBe(false);
  });

  it("keeps multi-backend switches off by default and preserves data when toggled", () => {
    // NFR-006: the four multi-backend feature switches default off.
    for (const id of [
      "MultiBackend",
      "SharedLibrary",
      "ZoderMcp",
      "TerminalBackend",
    ] as const) {
      expect(isFeatureEnabled(id)).toBe(false);
    }
    // Toggling a switch off must not delete existing backend config, threads,
    // grants or registry files in storage.
    localStorage.setItem("zoder.backends", JSON.stringify({ version: 1, activeId: "bundled", profiles: [] }));
    localStorage.setItem("zoder.threads", JSON.stringify({ version: 1, threads: [{ threadId: "t1" }] }));
    localStorage.setItem("zoder.mcpGrants", JSON.stringify({ version: 1, grants: [] }));
    setFeatureEnabled("MultiBackend", true);
    expect(isFeatureEnabled("MultiBackend")).toBe(true);
    setFeatureEnabled("MultiBackend", false);
    expect(isFeatureEnabled("MultiBackend")).toBe(false);
    expect(localStorage.getItem("zoder.backends")).not.toBeNull();
    expect(localStorage.getItem("zoder.threads")).toContain("t1");
    expect(localStorage.getItem("zoder.mcpGrants")).not.toBeNull();
  });
});
