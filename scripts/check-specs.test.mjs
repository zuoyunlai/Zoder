import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { validateSpecs } from "./check-specs.mjs";

const PRODUCT = [
  "# Example",
  "- 状态：已实现",
  "## Goals",
  "## Non-goals",
  "## 功能需求",
  "- **FR-001**：系统必须做 A。",
  "## 验收标准",
  "- **AC-001**（FR-001）：给定 X，当 Y，则 Z。",
  "## 成功标准",
  "- **SC-001**：100% 的请求在 200ms 内完成。",
  "## 不变量",
  "## 假设",
].join("\n");

const TECH = [
  "# Example",
  "## 现状代码",
  "## 方案要点",
  "## 风险",
  "## 测试",
  "## 回滚",
  "## 宪法检查",
  "- [x] I. 规格先行：已更新 PRODUCT。",
  "## 复杂度跟踪",
  "无。",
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

function errors(findings) {
  return findings.filter((finding) => finding.level === "error").map((finding) => finding.message);
}

function warnings(findings) {
  return findings
    .filter((finding) => finding.level === "warning")
    .map((finding) => finding.message);
}

function validate(files, options) {
  const dir = withSpecs(files);
  try {
    return validateSpecs(dir, options);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("accepts a complete spec and ignores the template", () => {
  const findings = validate({
    "feature/PRODUCT.md": PRODUCT,
    "feature/TECH.md": TECH,
    "_template/PRODUCT.md": "template",
  });

  assert.deepEqual(findings, []);
});

test("requires both files for every spec", () => {
  const findings = validate({ "feature/PRODUCT.md": PRODUCT });

  assert.deepEqual(errors(findings), ["feature: missing TECH.md"]);
});

test("requires the expected sections", () => {
  const findings = validate({
    "feature/PRODUCT.md": PRODUCT.replace("## 不变量", "## Notes"),
    "feature/TECH.md": TECH.replace("## 回滚", "## Later"),
  });

  assert.deepEqual(errors(findings), [
    "feature/PRODUCT.md: missing ## Invariants",
    "feature/TECH.md: missing ## Rollback",
  ]);
});

test("rejects duplicate requirement ids", () => {
  const findings = validate({
    "feature/PRODUCT.md": PRODUCT.replace(
      "- **FR-001**：系统必须做 A。",
      "- **FR-001**：系统必须做 A。\n- **FR-001**：系统必须做 B。",
    ),
    "feature/TECH.md": TECH,
  });

  assert.ok(errors(findings).includes("feature/PRODUCT.md: duplicate id FR-001"));
});

test("rejects acceptance criteria referencing unknown requirements", () => {
  const findings = validate({
    "feature/PRODUCT.md": PRODUCT.replace("（FR-001）", "（FR-999）"),
    "feature/TECH.md": TECH,
  });

  assert.ok(
    errors(findings).includes("feature/PRODUCT.md: AC-001 references unknown FR-999"),
  );
});

test("rejects requirements without acceptance coverage", () => {
  const findings = validate({
    "feature/PRODUCT.md": PRODUCT.replace(
      "- **FR-001**：系统必须做 A。",
      "- **FR-001**：系统必须做 A。\n- **FR-002**：系统必须做 B。",
    ),
    "feature/TECH.md": TECH,
  });

  assert.ok(
    errors(findings).includes(
      "feature/PRODUCT.md: FR-002 has no acceptance criterion (referenced by an AC-###)",
    ),
  );
});

test("rejects success criteria without a measurable value", () => {
  const findings = validate({
    "feature/PRODUCT.md": PRODUCT.replace(
      "- **SC-001**：100% 的请求在 200ms 内完成。",
      "- **SC-001**：系统要快。",
    ),
    "feature/TECH.md": TECH,
  });

  assert.ok(
    errors(findings).includes(
      "feature/PRODUCT.md: SC-001 has no measurable value (digit or [非构建型])",
    ),
  );
});

test("rejects unresolved clarifications in an implemented spec", () => {
  const findings = validate({
    "feature/PRODUCT.md": PRODUCT.replace(
      "系统必须做 A。",
      "系统必须做 A [NEEDS CLARIFICATION: which A?]。",
    ),
    "feature/TECH.md": TECH,
  });

  assert.ok(
    errors(findings).includes(
      "feature/PRODUCT.md: implemented spec still has [NEEDS CLARIFICATION] markers",
    ),
  );
});

test("warns about unresolved clarifications in a draft spec", () => {
  const findings = validate({
    "feature/PRODUCT.md": PRODUCT.replace("- 状态：已实现", "- 状态：草稿").replace(
      "系统必须做 A。",
      "系统必须做 A [NEEDS CLARIFICATION: which A?]。",
    ),
    "feature/TECH.md": TECH,
  });

  assert.deepEqual(errors(findings), []);
  assert.ok(
    warnings(findings).includes(
      "feature/PRODUCT.md: 1 unresolved [NEEDS CLARIFICATION] marker(s)",
    ),
  );
});

test("rejects an empty constitution check", () => {
  const findings = validate({
    "feature/PRODUCT.md": PRODUCT,
    "feature/TECH.md": TECH.replace(
      "## 宪法检查\n- [x] I. 规格先行：已更新 PRODUCT。",
      "## 宪法检查\n",
    ),
  });

  assert.ok(errors(findings).includes("feature/TECH.md: ## Constitution Check is empty"));
});

test("rejects tasks referencing unknown requirements", () => {
  const findings = validate({
    "feature/PRODUCT.md": PRODUCT,
    "feature/TECH.md": TECH,
    "feature/TASKS.md": "- [ ] T001 [FR-999] do something\n",
  });

  assert.ok(
    errors(findings).includes("feature/TASKS.md: T001 references unknown FR-999"),
  );
});

test("rejects unchecked checklist items for an implemented spec", () => {
  const findings = validate({
    "feature/PRODUCT.md": PRODUCT,
    "feature/TECH.md": TECH,
    "feature/checklists/requirements.md": "- [ ] CHK001 Are requirements clear?\n",
  });

  assert.ok(
    errors(findings).includes(
      "feature/checklists/requirements.md: 1 unchecked item(s)",
    ),
  );
});

test("validates the specs checked into the repository", () => {
  const dir = fileURLToPath(new URL("../docs/specs", import.meta.url));
  assert.deepEqual(errors(validateSpecs(dir)), []);
});
