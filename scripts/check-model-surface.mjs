#!/usr/bin/env node
// Warns when a change touches model-visible surfaces without eval evidence.
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SURFACES = [
  {
    label: "goose prompt / tool schema",
    match:
      /^patches\/goose\/.*(prompt|hint|context|tool|schema|skill|subagent|compact)/i,
  },
  {
    label: "engine settings",
    match:
      /^(ui\/src\/settings\/engine\.json|apps\/desktop\/src-tauri\/src\/engine_settings\.rs)$/,
  },
  {
    label: "provider presets",
    match: /^apps\/desktop\/src-tauri\/src\/provider_models\.rs$/,
  },
  {
    label: "context injection format",
    match:
      /^ui\/src\/(markdownMentions|contextChips|attachments|harnessStatus)\.(ts|tsx)$/,
  },
];

function normalize(path) {
  return path.replace(/\\/g, "/").replace(/^"|"$/g, "");
}

export function classify(paths) {
  const surfaces = [];
  const evalFiles = [];
  for (const raw of paths) {
    const path = normalize(raw);
    if (path.startsWith("docs/evaluation/")) {
      evalFiles.push(path);
      continue;
    }
    for (const surface of SURFACES) {
      if (surface.match.test(path)) {
        surfaces.push({ path, label: surface.label });
      }
    }
  }
  return { surfaces, evalFiles };
}

export function evaluate(paths) {
  const { surfaces, evalFiles } = classify(paths);
  return {
    surfaces,
    evalFiles,
    needsEval: surfaces.length > 0 && evalFiles.length === 0,
  };
}

export function changedPaths(root = process.cwd()) {
  const output = execFileSync("git", ["status", "--porcelain"], {
    cwd: root,
    encoding: "utf8",
  });
  return output
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const raw = line.slice(3).trim();
      const arrow = raw.indexOf(" -> ");
      return normalize(arrow >= 0 ? raw.slice(arrow + 4) : raw);
    });
}

const invokedDirectly =
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href.toLowerCase() ===
    pathToFileURL(fileURLToPath(import.meta.url)).href.toLowerCase();

if (invokedDirectly) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const strict = process.argv.includes("--strict");
  const result = evaluate(changedPaths(root));
  for (const surface of result.surfaces) {
    console.warn(
      `warning: model-visible surface changed: ${surface.path} (${surface.label})`,
    );
  }
  if (result.needsEval) {
    const message =
      "model-visible surfaces changed without evidence under docs/evaluation/; run an eval or explain why none is needed (see docs/model-visible-surface.md)";
    if (strict) {
      console.error(`error: ${message}`);
      process.exit(1);
    }
    console.warn(`warning: ${message}`);
  } else if (result.surfaces.length > 0) {
    console.log(
      `model-visible surfaces changed; eval evidence present (${result.evalFiles.length} file(s))`,
    );
  } else {
    console.log("no model-visible surfaces changed");
  }
}
