import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { analyzeSpecs, formatReport } from "./analyze-specs.mjs";

const PRODUCT = [
  "# Example",
  "- 状态：已实现",
  "## 功能需求",
  "- **FR-001**：系统必须在 200ms 内返回结果。",
  "## 验收标准",
  "- **AC-001**（FR-001）：给定请求，返回时间小于 200ms。",
  "## 成功标准",
  "- **SC-001**：100% 请求在 200ms 内完成。",
].join("\n");

const TECH = [
  "# Example",
  "## 宪法检查",
  "- [x] I. 规格先行：已更新 PRODUCT。",
  "## 复杂度跟踪",
  "无。",
].join("\n");

function withSpecs(files) {
  const dir = mkdtempSync(join(tmpdir(), "zoder-analyze-"));
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

function analyze(files) {
  const dir = withSpecs(files);
  try {
    return analyzeSpecs(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("reports no findings for a clean spec", () => {
  assert.deepEqual(
    analyze({ "feature/PRODUCT.md": PRODUCT, "feature/TECH.md": TECH }),
    [],
  );
});

test("flags vague requirements without metrics", () => {
  const findings = analyze({
    "feature/PRODUCT.md": PRODUCT.replace(
      "系统必须在 200ms 内返回结果。",
      "系统必须快速返回结果。",
    ),
    "feature/TECH.md": TECH,
  });

  assert.ok(
    findings.some(
      (finding) =>
        finding.category === "Ambiguity" &&
        finding.severity === "MEDIUM" &&
        finding.summary.includes("快速"),
    ),
  );
});

test("flags unresolved placeholders", () => {
  const findings = analyze({
    "feature/PRODUCT.md": PRODUCT.replace("系统必须在 200ms 内返回结果。", "TODO"),
    "feature/TECH.md": TECH,
  });

  assert.ok(findings.some((finding) => finding.category === "Placeholder"));
});

test("flags duplicate requirements", () => {
  const findings = analyze({
    "feature/PRODUCT.md": PRODUCT.replace(
      "- **FR-001**：系统必须在 200ms 内返回结果。",
      "- **FR-001**：系统必须在 200ms 内返回结果。\n- **FR-002**：系统必须在 200ms 内返回结果。",
    ),
    "feature/TECH.md": TECH,
  });

  assert.ok(findings.some((finding) => finding.category === "Duplication"));
});

test("flags requirements without acceptance coverage", () => {
  const findings = analyze({
    "feature/PRODUCT.md": PRODUCT.replace(
      "- **FR-001**：系统必须在 200ms 内返回结果。",
      "- **FR-001**：系统必须在 200ms 内返回结果。\n- **FR-002**：系统必须记录日志。",
    ),
    "feature/TECH.md": TECH,
  });

  assert.ok(
    findings.some(
      (finding) =>
        finding.category === "Coverage" &&
        finding.severity === "HIGH" &&
        finding.summary.includes("FR-002"),
    ),
  );
});

test("flags constitution violations hidden by an empty complexity section", () => {
  const findings = analyze({
    "feature/PRODUCT.md": PRODUCT,
    "feature/TECH.md": TECH.replace(
      "- [x] I. 规格先行：已更新 PRODUCT。",
      "- [ ] I. 规格先行：未更新 PRODUCT。",
    ),
  });

  assert.ok(
    findings.some(
      (finding) =>
        finding.category === "Inconsistency" && finding.severity === "HIGH",
    ),
  );
});

test("formats a readable report", () => {
  const report = formatReport([], 5);
  assert.match(report, /No findings/);
  assert.match(report, /Specs checked: 5/);
});
