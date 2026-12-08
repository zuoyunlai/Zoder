import assert from "node:assert/strict";
import { test } from "node:test";
import { classify, evaluate } from "./check-model-surface.mjs";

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
