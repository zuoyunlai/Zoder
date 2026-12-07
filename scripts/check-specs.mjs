#!/usr/bin/env node
// Validates docs/specs/<id>/{PRODUCT,TECH}.md against the shared template.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PRODUCT_SECTIONS = [
  { label: "Goals", aliases: ["Goals", "目标"] },
  { label: "Non-goals", aliases: ["Non-goals", "非目标"] },
  { label: "Acceptance criteria", aliases: ["Acceptance criteria", "验收标准"] },
  { label: "Invariants", aliases: ["Invariants", "不变量"] },
];

const TECH_SECTIONS = [
  { label: "Current state", aliases: ["Current state", "现状代码", "现状"] },
  { label: "Design", aliases: ["Design", "方案要点", "方案"] },
  { label: "Risks", aliases: ["Risks", "风险"] },
  { label: "Test plan", aliases: ["Test plan", "测试", "测试计划"] },
  { label: "Rollback", aliases: ["Rollback", "回滚"] },
];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function checkFile(specsDir, name, file, sections, failures) {
  const path = join(specsDir, name, file);
  if (!existsSync(path)) {
    failures.push(`${name}: missing ${file}`);
    return;
  }
  const text = readFileSync(path, "utf8");
  for (const section of sections) {
    const found = section.aliases.some((alias) =>
      new RegExp(`^##\\s+${escapeRegExp(alias)}\\s*$`, "m").test(text),
    );
    if (!found) {
      failures.push(`${name}/${file}: missing ## ${section.label}`);
    }
  }
}

export function validateSpecs(specsDir) {
  if (!existsSync(specsDir)) {
    return [`${specsDir}: not found`];
  }
  const failures = [];
  const specs = readdirSync(specsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
    .map((entry) => entry.name)
    .sort();
  for (const name of specs) {
    checkFile(specsDir, name, "PRODUCT.md", PRODUCT_SECTIONS, failures);
    checkFile(specsDir, name, "TECH.md", TECH_SECTIONS, failures);
  }
  return failures;
}

const invokedDirectly =
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href.toLowerCase() ===
    pathToFileURL(fileURLToPath(import.meta.url)).href.toLowerCase();

if (invokedDirectly) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const failures = validateSpecs(join(root, "docs/specs"));
  if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    process.exit(1);
  }
  console.log("specs ok");
}
