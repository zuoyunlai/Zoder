/**
 * Built-in adapter presets (FR-016, AC-017) — EB T028.
 *
 * A preset is a read-only form template: picking one only prefills a
 * `BackendProfile`, which still goes through the FR-012 command confirmation
 * and gets its own `trustedHash`. Nothing here installs, upgrades or starts a
 * backend, and nothing here spawns a process.
 *
 * Command names stay bare (`goose`, `npx`, `gemini`) on purpose. Path
 * resolution is EB T029 and the Windows `npx.cmd` wrapping is EB T030;
 * `build_stdio_command` (apps/desktop/src-tauri/src/backend.rs) only accepts a
 * command that names an existing file, so a preset is a template and never a
 * runtime profile.
 *
 * Mirrored by `apps/desktop/src-tauri/src/backend_presets.rs`. The two tables
 * are short enough to diff by eye and both suites assert the same invariants.
 */

export type BackendPresetId = "goose" | "claude-code" | "codex" | "gemini";

/** The tokens `where.exe` is asked about on Windows (TECH.md §1.1). */
export type PresetDependency = "goose" | "gemini" | "node" | "npx";

/**
 * Stable id for the authentication hint. The sentence itself belongs to the
 * selector (EB T031) so the same line is never translated twice: the preset
 * data carries the key, the UI carries the copy.
 */
export type PresetAuthHint =
  | "goose-provider-config"
  | "claude-login"
  | "codex-app-server"
  | "gemini-login";

export type BackendPreset = {
  readonly id: BackendPresetId;
  readonly label: string;
  readonly command: string;
  readonly args: readonly string[];
  /** Verified on 2026-12-09, or {@link USER_INSTALLED_VERSION}. */
  readonly verifiedVersion: string;
  /** Minimum version the catalog requires; empty when unverified/unknown. */
  readonly minVersion: string;
  readonly surface: "structured" | "terminal" | "both";
  readonly verifiedStatus: "verified" | "user-installed" | "unverified";
  readonly verifiedAt: string;
  readonly dependencies: readonly PresetDependency[];
  readonly sourceUrl: string;
  readonly authHint: PresetAuthHint;
};

/** Sentinel: this preset runs whatever the user installed. */
export const USER_INSTALLED_VERSION = "user-installed";

export const BACKEND_PRESETS: readonly BackendPreset[] = [
  {
    id: "goose",
    label: "Goose",
    command: "goose",
    args: ["acp"],
    // Pins the tag link below from the in-repo patch pin
    // `patches/goose/README.md` (tag v1.62.0).
    verifiedVersion: "v1.62.0",
    minVersion: "v1.62.0",
    surface: "structured",
    verifiedStatus: "verified",
    verifiedAt: "2026-12-10",
    dependencies: ["goose"],
    sourceUrl: "https://github.com/aaif-goose/goose/tree/v1.62.0",
    authHint: "goose-provider-config",
  },
  {
    id: "claude-code",
    label: "Claude Code",
    command: "npx",
    args: ["-y", "@agentclientprotocol/claude-agent-acp@0.116.0"],
    verifiedVersion: "0.116.0",
    minVersion: "0.116.0",
    surface: "structured",
    verifiedStatus: "verified",
    verifiedAt: "2026-12-10",
    dependencies: ["node", "npx"],
    sourceUrl:
      "https://www.npmjs.com/package/@agentclientprotocol/claude-agent-acp",
    authHint: "claude-login",
  },
  {
    id: "codex",
    label: "Codex",
    command: "npx",
    args: ["-y", "@agentclientprotocol/codex-acp@2.13.0"],
    verifiedVersion: "2.13.0",
    minVersion: "2.13.0",
    surface: "structured",
    verifiedStatus: "verified",
    verifiedAt: "2026-12-10",
    dependencies: ["node", "npx"],
    sourceUrl: "https://www.npmjs.com/package/@agentclientprotocol/codex-acp",
    authHint: "codex-app-server",
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    command: "gemini",
    args: ["--acp"],
    verifiedVersion: USER_INSTALLED_VERSION,
    minVersion: "",
    surface: "structured",
    verifiedStatus: "user-installed",
    verifiedAt: "2026-12-09",
    dependencies: ["gemini"],
    sourceUrl: "https://geminicli.com/docs/cli/acp-mode",
    authHint: "gemini-login",
  },
];

/** The preset with this id, or `undefined` for anything unknown. */
export function findBackendPreset(id: string): BackendPreset | undefined {
  return BACKEND_PRESETS.find((preset) => preset.id === id);
}

/**
 * How each dependency is named in the install hint. These are the installed
 * products' own names (`Node.js`, `npx`, `goose`, `Gemini CLI`), so they are
 * shown verbatim in every language — the sentence around them is translated.
 */
export const PRESET_DEPENDENCY_LABELS: Record<PresetDependency, string> = {
  goose: "goose",
  gemini: "Gemini CLI",
  node: "Node.js",
  npx: "npx",
};

/**
 * The preset's dependencies the probe did not report as available, in table
 * order. A token the probe never answered counts as missing: an incomplete
 * answer must not read as "installed".
 */
export function missingPresetDependencies(
  preset: BackendPreset,
  available: Readonly<Record<string, boolean>>,
): PresetDependency[] {
  return preset.dependencies.filter((token) => available[token] !== true);
}
