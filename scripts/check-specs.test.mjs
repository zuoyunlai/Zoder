import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { validateSpecs } from "./check-specs.mjs";

const PRODUCT = [
  "# Example",
  "## Intent",
  "## Goals",
  "## Non-goals",
  "## Acceptance criteria",
  "## Invariants",
].join("\n");

const TECH = [
  "# Example",
  "## Current state",
  "## Design",
  "## Risks",
  "## Test plan",
  "## Rollback",
].join("\n");

function withSpecs(files) {
  const dir = mkdtempSync(join(tmpdir(), "zoder-specs-"));
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

test("accepts a complete spec and ignores the template", () => {
  const dir = withSpecs({
    "feature/PRODUCT.md": PRODUCT,
    "feature/TECH.md": TECH,
    "_template/PRODUCT.md": "template",
  });

  assert.deepEqual(validateSpecs(dir), []);
  rmSync(dir, { recursive: true, force: true });
});

test("requires both files for every spec", () => {
  const dir = withSpecs({ "feature/PRODUCT.md": PRODUCT });

  assert.deepEqual(validateSpecs(dir), ["feature: missing TECH.md"]);
  rmSync(dir, { recursive: true, force: true });
});

test("requires the expected sections", () => {
  const dir = withSpecs({
    "feature/PRODUCT.md": PRODUCT.replace("## Invariants", "## Notes"),
    "feature/TECH.md": TECH.replace("## Rollback", "## Later"),
  });

  assert.deepEqual(validateSpecs(dir), [
    "feature/PRODUCT.md: missing ## Invariants",
    "feature/TECH.md: missing ## Rollback",
  ]);
  rmSync(dir, { recursive: true, force: true });
});

test("validates the specs checked into the repository", () => {
  const dir = fileURLToPath(new URL("../docs/specs", import.meta.url));
  assert.deepEqual(validateSpecs(dir), []);
});
