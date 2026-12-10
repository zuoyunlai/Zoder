import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { changedPaths, classify, evaluate } from "./check-model-surface.mjs";

test("flags model-visible surfaces", () => {
  const result = classify([
    "patches/goose/0060-prompt-change.patch",
    "ui/src/settings/engine.json",
    "apps/desktop/src-tauri/src/provider_models.rs",
    "ui/src/attachments.ts",
    "ui/src/harnessStatus.ts",
  ]);

  assert.equal(result.surfaces.length, 5);
  assert.ok(
    result.surfaces.some(
      (surface) => surface.label === "goose prompt / tool schema",
    ),
  );
  assert.ok(
    result.surfaces.some((surface) => surface.label === "engine settings"),
  );
});

test("ignores non-model-visible files", () => {
  const result = classify([
    "ui/src/components/StatusBar.tsx",
    "patches/goose/0001-windows-utf8-shell.patch",
  ]);

  assert.deepEqual(result.surfaces, []);
});

test("requires eval evidence for surface changes", () => {
  assert.equal(
    evaluate(["patches/goose/0060-hint-fix.patch"]).needsEval,
    true,
  );
  assert.equal(
    evaluate([
      "patches/goose/0060-hint-fix.patch",
      "docs/evaluation/2026-12-08-skill-trigger.md",
    ]).needsEval,
    false,
  );
});

test("normalizes backslashes and quoted paths", () => {
  const result = classify([
    "ui\\src\\attachments.ts",
    '"ui/src/settings/engine.json"',
  ]);

  assert.equal(result.surfaces.length, 2);
});

test("includes commits ahead of the base branch and uncommitted files", () => {
  const dir = mkdtempSync(join(tmpdir(), "model-surface-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "test");
    writeFileSync(join(dir, "readme.txt"), "base");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "feature");
    mkdirSync(join(dir, "patches"));
    writeFileSync(join(dir, "patches", "0060-hint.patch"), "x");
    git("add", ".");
    git("commit", "-q", "-m", "committed surface change");
    writeFileSync(join(dir, "dirty.txt"), "x");

    const paths = changedPaths(dir, "main");

    assert.ok(paths.includes("patches/0060-hint.patch"));
    assert.ok(paths.includes("dirty.txt"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
