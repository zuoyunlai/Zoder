import { describe, expect, it } from "vitest";
import {
  BACKEND_PRESETS,
  findBackendPreset,
  missingPresetDependencies,
  PRESET_DEPENDENCY_LABELS,
  USER_INSTALLED_VERSION,
  type PresetDependency,
} from "./backendPresets";

const ALLOWED_DEPENDENCIES: readonly PresetDependency[] = [
  "goose",
  "gemini",
  "node",
  "npx",
];

/** `@agentclientprotocol/<name>@<semver>`, the pin form the npx presets use. */
const PINNED_PACKAGE = /^@agentclientprotocol\/[\w-]+@(\d+\.\d+\.\d+)$/;

/**
 * The package each npx preset must launch, written out here rather than
 * derived from the table under test: swapping two package strings has to fail.
 */
const EXPECTED_NPX_PACKAGE: Readonly<Record<string, string | undefined>> = {
  "claude-code": "@agentclientprotocol/claude-agent-acp",
  codex: "@agentclientprotocol/codex-acp",
};

describe("BACKEND_PRESETS", () => {
  it("lists the four adapter presets exactly once", () => {
    const ids = BACKEND_PRESETS.map((preset) => preset.id);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    expect([...ids].sort()).toEqual(["claude-code", "codex", "gemini", "goose"]);
  });

  it("keeps every command a bare name, never a resolved path", () => {
    for (const preset of BACKEND_PRESETS) {
      expect(preset.command.trim()).not.toBe("");
      expect(preset.command).not.toMatch(/[\\/\s=]/);
      // Resolution is EB T029/T030; a suffix here would claim one already.
      expect(preset.command).not.toMatch(/\.(exe|cmd|bat)$/i);
    }
  });

  it("gives every preset at least one non-empty argument", () => {
    for (const preset of BACKEND_PRESETS) {
      expect(preset.args.length).toBeGreaterThan(0);
      for (const argument of preset.args) {
        expect(argument).not.toBe("");
      }
    }
  });

  it("pins each npx package to the version verified for it", () => {
    for (const preset of BACKEND_PRESETS.filter(
      (candidate) => candidate.command === "npx",
    )) {
      expect(preset.args[0]).toBe("-y");
      const expectedPackage = EXPECTED_NPX_PACKAGE[preset.id];
      // A new npx row has to declare its package here, not inherit one.
      expect(
        expectedPackage,
        `${preset.id} needs an entry in EXPECTED_NPX_PACKAGE`,
      ).toBeDefined();
      const pinned = preset.args.filter((argument) =>
        PINNED_PACKAGE.test(argument),
      );
      expect(pinned).toEqual([
        `${expectedPackage}@${preset.verifiedVersion}`,
      ]);
    }
  });

  it("leaves the version unspecified only for an install owned by the user", () => {
    for (const preset of BACKEND_PRESETS) {
      expect(preset.verifiedVersion).not.toBe("");
      if (preset.verifiedVersion === USER_INSTALLED_VERSION) {
        expect(preset.id).toBe("gemini");
      }
    }
    expect(
      BACKEND_PRESETS.some(
        (preset) => preset.verifiedVersion === USER_INSTALLED_VERSION,
      ),
    ).toBe(true);
  });

  it("points every preset at a plain https source", () => {
    for (const preset of BACKEND_PRESETS) {
      expect(preset.sourceUrl.startsWith("https://")).toBe(true);
      const url = new URL(preset.sourceUrl);
      expect(url.protocol).toBe("https:");
      expect(url.search).toBe("");
      expect(url.hash).toBe("");
      expect(url.username).toBe("");
    }
  });

  it("probes only the dependencies TECH.md §1.1 names", () => {
    for (const preset of BACKEND_PRESETS) {
      expect(preset.dependencies.length).toBeGreaterThan(0);
      for (const dependency of preset.dependencies) {
        expect(ALLOWED_DEPENDENCIES).toContain(dependency);
      }
      expect(new Set(preset.dependencies).size).toBe(
        preset.dependencies.length,
      );
    }
  });

  it("carries no credential or Zoder-owned field", () => {
    for (const preset of BACKEND_PRESETS) {
      const text = JSON.stringify(preset).toLowerCase();
      expect(text).not.toMatch(/zoder_|secret|token|api_key|apikey|password/);
    }
  });

  it("gives every preset its own authentication hint", () => {
    const hints = BACKEND_PRESETS.map((preset) => preset.authHint);
    expect(new Set(hints).size).toBe(hints.length);
    for (const hint of hints) {
      expect(hint).not.toBe("");
    }
  });
});

describe("findBackendPreset", () => {
  it("returns the preset for a known id", () => {
    expect(findBackendPreset("codex")?.command).toBe("npx");
  });

  it("returns undefined for an id that is not a preset", () => {
    expect(findBackendPreset("bundled")).toBeUndefined();
  });
});

describe("missingPresetDependencies", () => {
  it("names the declared dependencies the probe did not find", () => {
    const codex = findBackendPreset("codex")!;
    expect(
      missingPresetDependencies(codex, { node: true, npx: false }),
    ).toEqual(["npx"]);
    expect(missingPresetDependencies(codex, {})).toEqual(["node", "npx"]);
  });

  it("keeps the table order and never reports a token the preset omits", () => {
    const gemini = findBackendPreset("gemini")!;
    // A probe answer about node/npx says nothing about gemini.
    expect(missingPresetDependencies(gemini, { node: true, npx: true })).toEqual([
      "gemini",
    ]);
    expect(missingPresetDependencies(gemini, { gemini: true })).toEqual([]);
  });
});

describe("PRESET_DEPENDENCY_LABELS", () => {
  it("names every probe token with the product it belongs to", () => {
    expect(PRESET_DEPENDENCY_LABELS).toEqual({
      goose: "goose",
      gemini: "Gemini CLI",
      node: "Node.js",
      npx: "npx",
    });
  });
});
