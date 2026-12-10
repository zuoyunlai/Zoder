import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkCapabilities } from "./check-capabilities.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tauri = join(root, "apps", "desktop", "src-tauri");

function mainRs(commands) {
  return [
    "    let app = tauri::Builder::default()",
    "        .invoke_handler(tauri::generate_handler![",
    ...commands.map((command) => `            module::${command},`),
    "        ])",
    "        .build(tauri::generate_context!());",
  ].join("\n");
}

function buildRs(commands) {
  return [
    "// Declaring an app command switches the app ACL to deny-by-default.",
    "const GATED_COMMANDS: &[&str] = &[",
    ...commands.map((command) => `    "${command}",`),
    "];",
    "",
    "fn main() {}",
  ].join("\n");
}

function capability(...permissions) {
  return JSON.stringify({ identifier: "default", permissions });
}

// Mirrors what tauri-build derives for a command: `open_path` -> `allow-open-path`.
function allow(command) {
  return `allow-${command.replace(/_/g, "-")}`;
}

const ONE_COMMAND = ["open_path"];

test("flags a declared command without an allow permission", () => {
  const result = checkCapabilities({
    mainRs: mainRs(ONE_COMMAND),
    buildRs: buildRs(ONE_COMMAND),
    capabilityJson: capability("core:default"),
    permissionFiles: [],
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.missingInCapability, ["open_path"]);
  assert.deepEqual(result.missingInBuild, []);
  assert.deepEqual(result.extraInCapability, []);
  assert.deepEqual(result.stalePermissions, []);
});

test("passes when registry, build.rs and capability agree", () => {
  const result = checkCapabilities({
    mainRs: mainRs(ONE_COMMAND),
    buildRs: buildRs(ONE_COMMAND),
    capabilityJson: capability("core:default", "allow-open-path"),
    permissionFiles: ["open_path.toml"],
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.missingInBuild, []);
  assert.deepEqual(result.missingInCapability, []);
  assert.deepEqual(result.extraInCapability, []);
  assert.deepEqual(result.stalePermissions, []);
});

test("flags a registered command missing from build.rs", () => {
  const result = checkCapabilities({
    mainRs: mainRs(["open_path", "read_workspace_file"]),
    buildRs: buildRs(["open_path"]),
    capabilityJson: capability("core:default", "allow-open-path"),
    permissionFiles: ["open_path.toml"],
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.missingInBuild, ["read_workspace_file"]);
  assert.deepEqual(result.missingInCapability, []);
});

test("flags allow entries for commands that are not declared", () => {
  const result = checkCapabilities({
    mainRs: mainRs(ONE_COMMAND),
    buildRs: buildRs(ONE_COMMAND),
    capabilityJson: capability(
      "core:default",
      "allow-open-path",
      "allow-gone-command",
    ),
    permissionFiles: ["open_path.toml"],
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.extraInCapability, ["allow-gone-command"]);
  assert.deepEqual(result.missingInBuild, []);
  assert.deepEqual(result.missingInCapability, []);
});

test("flags generated permissions for undeclared commands as stale", () => {
  const result = checkCapabilities({
    mainRs: mainRs(ONE_COMMAND),
    buildRs: buildRs(ONE_COMMAND),
    capabilityJson: capability("core:default", "allow-open-path"),
    permissionFiles: ["open_path.toml", "renamed_away.toml"],
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.stalePermissions, ["renamed_away"]);
});

test("parses a multi-line build.rs array with comments and ordering", () => {
  const result = checkCapabilities({
    mainRs: mainRs(["alpha_command", "beta_command"]),
    buildRs: [
      "// The high-risk group is listed first.",
      "const GATED_COMMANDS: &[&str] = &[",
      "    // High-risk: writes, process spawn, network exposure, secrets",
      '    "alpha_command",',
      "    // Baseline: remaining registered commands",
      '    "beta_command",',
      "];",
    ].join("\n"),
    capabilityJson: capability("core:default", "allow-alpha-command"),
    permissionFiles: ["alpha_command.toml", "beta_command.toml"],
  });

  assert.deepEqual(result.missingInCapability, ["beta_command"]);
  assert.deepEqual(result.missingInBuild, []);
  assert.deepEqual(result.extraInCapability, []);
  assert.deepEqual(result.stalePermissions, []);
});

test("ignores plugin defaults in the capability", () => {
  const result = checkCapabilities({
    mainRs: mainRs(ONE_COMMAND),
    buildRs: buildRs(ONE_COMMAND),
    capabilityJson: capability(
      "core:default",
      "window-state:default",
      "notification:default",
      "updater:default",
      "allow-open-path",
    ),
    permissionFiles: ["open_path.toml"],
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.extraInCapability, []);
});

test("treats allow entries case-sensitively and ignores deny entries", () => {
  const result = checkCapabilities({
    mainRs: mainRs(ONE_COMMAND),
    buildRs: buildRs(ONE_COMMAND),
    capabilityJson: capability("core:default", "allow-open-path", "deny-open-path"),
    permissionFiles: ["open_path.toml"],
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.extraInCapability, []);
});

test("the real tree is in sync", () => {
  const permissionFiles = readdirSync(
    join(tauri, "permissions", "autogenerated"),
  ).filter((name) => name.endsWith(".toml"));

  const result = checkCapabilities({
    mainRs: readFileSync(join(tauri, "src", "main.rs"), "utf8"),
    buildRs: readFileSync(join(tauri, "build.rs"), "utf8"),
    capabilityJson: readFileSync(
      join(tauri, "capabilities", "default.json"),
      "utf8",
    ),
    permissionFiles,
  });

  assert.deepEqual(
    {
      ok: result.ok,
      missingInBuild: result.missingInBuild,
      missingInCapability: result.missingInCapability,
      extraInCapability: result.extraInCapability,
      stalePermissions: result.stalePermissions,
    },
    {
      ok: true,
      missingInBuild: [],
      missingInCapability: [],
      extraInCapability: [],
      stalePermissions: [],
    },
  );
});
