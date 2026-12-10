#!/usr/bin/env node
// Keeps the command registry, build.rs declarations, the main-window capability
// and the generated permissions in sync. Declaring an app command makes the app
// ACL deny-by-default, so a registered command that is missing from either
// build.rs or the capability fails at runtime instead of at build time.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ALLOW_PREFIX = "allow-";

function stripLineComments(text) {
  // None of the parsed arrays contain "//" inside a string literal.
  return text.replace(/\/\/[^\n]*/g, "");
}

function bracketBody(text, from) {
  const open = text.indexOf("[", from);
  if (open < 0) {
    return "";
  }
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === "[") {
      depth += 1;
    } else if (text[index] === "]") {
      depth -= 1;
      if (depth === 0) {
        return stripLineComments(text.slice(open + 1, index));
      }
    }
  }
  return "";
}

// Extracts the command names from `tauri::generate_handler![module::command, ...]`.
export function parseRegistry(mainRs) {
  const source = stripLineComments(mainRs);
  const anchor = source.indexOf("generate_handler!");
  if (anchor < 0) {
    return [];
  }
  const body = bracketBody(source, anchor);
  return body
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => entry.split("::").pop().trim())
    .filter(Boolean);
}

// Extracts the `GATED_COMMANDS` array from build.rs.
export function parseDeclared(buildRs) {
  const source = stripLineComments(buildRs);
  const anchor = source.indexOf("GATED_COMMANDS");
  if (anchor < 0) {
    return [];
  }
  // Start after `=` so the `&[&str]` type annotation is not mistaken for the array.
  const assignment = source.indexOf("=", anchor);
  const body = bracketBody(source, assignment < 0 ? anchor : assignment);
  const commands = [];
  for (const match of body.matchAll(/["']([^"']+)["']/g)) {
    commands.push(match[1]);
  }
  return commands;
}

// App-command permissions are the bare `allow-*` entries; `core:default` and the
// other plugin defaults use a namespace and are not app commands.
export function parseAllowed(capabilityJson) {
  const parsed = JSON.parse(capabilityJson);
  const permissions = Array.isArray(parsed.permissions) ? parsed.permissions : [];
  return permissions
    .map((permission) =>
      typeof permission === "string" ? permission : permission?.identifier,
    )
    .filter((identifier) => typeof identifier === "string")
    .filter((identifier) => identifier.startsWith(ALLOW_PREFIX));
}

// tauri-build derives `allow-<command>` with underscores turned into dashes.
function kebab(command) {
  return command.replace(/_/g, "-");
}

export function checkCapabilities({
  mainRs,
  buildRs,
  capabilityJson,
  permissionFiles = [],
}) {
  const registry = parseRegistry(mainRs);
  const declared = parseDeclared(buildRs);
  const allowed = parseAllowed(capabilityJson);

  const declaredSet = new Set(declared);
  const declaredKebab = new Set(declared.map(kebab));
  const allowedKebab = new Set(
    allowed.map((identifier) => identifier.slice(ALLOW_PREFIX.length)),
  );

  const missingInBuild = registry.filter((command) => !declaredSet.has(command));
  const missingInCapability = declared.filter(
    (command) => !allowedKebab.has(kebab(command)),
  );
  const extraInCapability = allowed.filter(
    (identifier) => !declaredKebab.has(identifier.slice(ALLOW_PREFIX.length)),
  );
  const stalePermissions = permissionFiles
    .map((file) => file.replace(/\.toml$/i, ""))
    .filter((stem) => !declaredSet.has(stem))
    .sort();

  const counts = {
    registry: registry.length,
    declared: declared.length,
    allowed: allowed.length,
    generated: permissionFiles.length,
  };

  return {
    // Fails closed: an empty registry or an empty GATED_COMMANDS means the
    // parser found nothing, so the empty diff lists below prove nothing.
    ok:
      counts.registry > 0 &&
      counts.declared > 0 &&
      missingInBuild.length === 0 &&
      missingInCapability.length === 0 &&
      extraInCapability.length === 0 &&
      stalePermissions.length === 0,
    counts,
    missingInBuild,
    missingInCapability,
    extraInCapability,
    stalePermissions,
  };
}

const invokedDirectly =
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href.toLowerCase() ===
    pathToFileURL(fileURLToPath(import.meta.url)).href.toLowerCase();

if (invokedDirectly) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const tauri = join(root, "apps", "desktop", "src-tauri");
  const result = checkCapabilities({
    mainRs: readFileSync(join(tauri, "src", "main.rs"), "utf8"),
    buildRs: readFileSync(join(tauri, "build.rs"), "utf8"),
    capabilityJson: readFileSync(
      join(tauri, "capabilities", "default.json"),
      "utf8",
    ),
    permissionFiles: readdirSync(join(tauri, "permissions", "autogenerated"))
      .filter((file) => file.endsWith(".toml"))
      .sort(),
  });

  const { counts } = result;
  console.log(
    `capabilities: ${counts.registry} registered, ${counts.declared} declared in build.rs, ${counts.allowed} allowed in capabilities/default.json, ${counts.generated} generated permissions`,
  );

  const report = (label, values, hint) => {
    if (values.length === 0) {
      return;
    }
    console.error(`error: ${label} (${values.length}): ${values.join(", ")}`);
    if (hint) {
      console.error(`  ${hint}`);
    }
  };

  report(
    "registered in main.rs but not declared in build.rs; add them to GATED_COMMANDS",
    result.missingInBuild,
  );
  report(
    "declared in build.rs but not allowed in capabilities/default.json; add the allow-* identifiers",
    result.missingInCapability,
    result.missingInCapability
      .map((command) => `${command} -> ${ALLOW_PREFIX}${kebab(command)}`)
      .join(", "),
  );
  report(
    "allowed in capabilities/default.json but not declared in build.rs; remove or declare them",
    result.extraInCapability,
  );
  report(
    "generated permissions for undeclared commands; delete the stale TOMLs",
    result.stalePermissions,
  );

  // The diff lists above are empty when nothing was parsed, so say so plainly
  // instead of exiting 1 with no explanation.
  if (counts.registry === 0) {
    console.error(
      "error: no commands parsed from src/main.rs; expected a tauri::generate_handler![...] registry (did invoke_handler move to lib.rs?)",
    );
  }
  if (counts.declared === 0) {
    console.error(
      "error: no commands parsed from build.rs; expected a GATED_COMMANDS array",
    );
  }

  if (!result.ok) {
    process.exit(1);
  }
  console.log("capabilities in sync");
}
