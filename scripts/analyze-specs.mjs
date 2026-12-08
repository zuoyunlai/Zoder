#!/usr/bin/env node
// Read-only specification analysis. Complements check-specs.mjs with
// ambiguity, duplication, placeholder and consistency findings.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  extractRefs,
  parseDefinitions,
  sectionBody,
} from "./check-specs.mjs";

const SEVERITY_ORDER = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

const VAGUE_WORDS = [
  "快速",
  "迅速",
  "流畅",
  "稳定",
  "友好",
  "易用",
  "灵活",
  "强大",
  "高效",
  "可靠",
  "安全",
  "高性能",
  "直观",
  "简洁",
  "丰富",
  "完善",
  "fast",
  "quick",
  "scalable",
  "secure",
  "robust",
  "intuitive",
  "seamless",
  "efficient",
  "reliable",
  "user-friendly",
];

const TERM_PAIRS = [
  ["会话", "session"],
  ["工作区", "workspace"],
  ["审批", "permission"],
  ["技能", "skill"],
  ["配方", "recipe"],
  ["扩展", "extension"],
];

function stripCode(text) {
  return text
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`]*`/g, "");
}

function lineOf(text, needle) {
  const index = text.indexOf(needle);
  if (index === -1) return 0;
  return text.slice(0, index).split(/\r?\n/).length;
}

function hasMetric(text) {
  return /\d|[<>≤≥=]|ms\b|KB|MB|GB|%|秒|毫秒/i.test(text);
}

function isWhitelisted(text, word) {
  if (word === "稳定" && /稳定排序/.test(text)) return true;
  if (word === "安全" && /安全边界|安全模式|安全约束|安全存储/.test(text)) return true;
  if (word === "reliable" && /stable sort/i.test(text)) return true;
  return false;
}

function normalize(text) {
  return text
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/\b(?:FR|NFR|AC|SC)-\d{3}\b/g, "")
    .replace(/[\s，。；、：:,.!?！？"'“”‘’（）()\[\]【】]/g, "")
    .toLowerCase();
}

function bigrams(value) {
  const result = new Set();
  for (let index = 0; index < value.length - 1; index += 1) {
    result.add(value.slice(index, index + 2));
  }
  return result;
}

function similarity(left, right) {
  const a = bigrams(left);
  const b = bigrams(right);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function readIfExists(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function addFinding(findings, counters, category, severity, location, summary, recommendation) {
  const prefix = category[0];
  counters[prefix] = (counters[prefix] ?? 0) + 1;
  findings.push({
    id: `${prefix}${counters[prefix]}`,
    category,
    severity,
    location,
    summary,
    recommendation,
  });
}

function analyzeSpec(specsDir, name, findings, counters) {
  const product = readIfExists(join(specsDir, name, "PRODUCT.md"));
  const tech = readIfExists(join(specsDir, name, "TECH.md"));
  const tasks = readIfExists(join(specsDir, name, "TASKS.md"));
  if (!product && !tech) return;

  const status = product.match(/^-\s*状态[：:]\s*(\S+)/m)?.[1] ?? "";
  const definitions = [
    ...parseDefinitions(sectionBody(product, ["功能需求", "功能要求", "Functional requirements"]), "FR"),
    ...parseDefinitions(sectionBody(product, ["功能需求", "功能要求", "Functional requirements"]), "NFR"),
    ...parseDefinitions(sectionBody(product, ["验收标准", "Acceptance criteria"]), "AC"),
    ...parseDefinitions(sectionBody(product, ["成功标准", "成功指标", "Success criteria"]), "SC"),
  ];

  for (const definition of definitions) {
    const location = `${name}/PRODUCT.md:${lineOf(product, definition.raw)}`;
    for (const word of VAGUE_WORDS) {
      if (!definition.text.toLowerCase().includes(word)) continue;
      if (isWhitelisted(definition.text, word)) continue;
      if (hasMetric(definition.text)) continue;
      addFinding(
        findings,
        counters,
        "Ambiguity",
        "MEDIUM",
        location,
        `${definition.id} 使用“${word}”但没有量化指标`,
        "改成可测量的阈值，或说明为什么无法量化",
      );
      break;
    }
  }

  for (const [file, text] of [
    [`${name}/PRODUCT.md`, product],
    [`${name}/TECH.md`, tech],
    [`${name}/TASKS.md`, tasks],
  ]) {
    if (!text) continue;
    const lines = stripCode(text).split(/\r?\n/);
    lines.forEach((line, index) => {
      if (/\bTODO\b|\bTKTK\b|\?\?\?|<placeholder>/i.test(line)) {
        addFinding(
          findings,
          counters,
          "Placeholder",
          "MEDIUM",
          `${file}:${index + 1}`,
          "存在未解析占位符",
          "补齐内容或标注为后续任务",
        );
      }
    });
  }

  const clarifications = [...product.matchAll(/\[NEEDS CLARIFICATION[^\]]*\]/gi)];
  if (clarifications.length > 0) {
    addFinding(
      findings,
      counters,
      "Ambiguity",
      status === "已实现" ? "HIGH" : "MEDIUM",
      `${name}/PRODUCT.md`,
      `仍有 ${clarifications.length} 个 [NEEDS CLARIFICATION] 标记`,
      "运行 /spec-clarify 解决后再实现",
    );
  }

  for (const prefix of ["FR", "NFR", "AC", "SC"]) {
    const group = definitions.filter((definition) => definition.id.startsWith(`${prefix}-`));
    for (let left = 0; left < group.length; left += 1) {
      for (let right = left + 1; right < group.length; right += 1) {
        const a = normalize(group[left].text);
        const b = normalize(group[right].text);
        if (!a || !b) continue;
        if (a === b) {
          addFinding(
            findings,
            counters,
            "Duplication",
            "MEDIUM",
            `${name}/PRODUCT.md:${lineOf(product, group[left].raw)}`,
            `${group[left].id} 与 ${group[right].id} 内容重复`,
            "合并为一条，保留更清晰的表述",
          );
        } else if (similarity(a, b) >= 0.9) {
          addFinding(
            findings,
            counters,
            "Duplication",
            "LOW",
            `${name}/PRODUCT.md:${lineOf(product, group[left].raw)}`,
            `${group[left].id} 与 ${group[right].id} 高度相似`,
            "确认是否真的需要两条独立需求",
          );
        }
      }
    }
  }

  const requirements = new Map();
  for (const definition of definitions) {
    if (definition.id.startsWith("FR-") || definition.id.startsWith("NFR-")) {
      requirements.set(definition.id, definition);
    }
  }
  const covered = new Set();
  for (const definition of definitions) {
    if (!definition.id.startsWith("AC-")) continue;
    const refs = extractRefs(`${definition.meta} ${definition.text}`).filter(
      (ref) => ref.startsWith("FR-") || ref.startsWith("NFR-"),
    );
    if (refs.length === 0) {
      addFinding(
        findings,
        counters,
        "Coverage",
        "HIGH",
        `${name}/PRODUCT.md:${lineOf(product, definition.raw)}`,
        `${definition.id} 没有引用任何 FR-/NFR-`,
        "补上对应需求，或删除该验收标准",
      );
    }
    for (const ref of refs) {
      if (!requirements.has(ref)) {
        addFinding(
          findings,
          counters,
          "Coverage",
          "HIGH",
          `${name}/PRODUCT.md:${lineOf(product, definition.raw)}`,
          `${definition.id} 引用了不存在的 ${ref}`,
          "修正引用或补充该需求",
        );
      }
      covered.add(ref);
    }
  }
  for (const id of requirements.keys()) {
    if (!covered.has(id)) {
      addFinding(
        findings,
        counters,
        "Coverage",
        "HIGH",
        `${name}/PRODUCT.md`,
        `${id} 没有任何验收标准覆盖`,
        "补 AC-###，或删除该需求",
      );
    }
  }

  for (const [file, text] of [
    [`${name}/TECH.md`, tech],
    [`${name}/TASKS.md`, tasks],
  ]) {
    if (!text) continue;
    for (const ref of extractRefs(text)) {
      if (!ref.startsWith("FR-") && !ref.startsWith("NFR-")) continue;
      if (!requirements.has(ref)) {
        addFinding(
          findings,
          counters,
          "Coverage",
          "HIGH",
          file,
          `引用了 PRODUCT.md 中不存在的 ${ref}`,
          "修正引用或补充需求",
        );
      }
    }
  }

  const constitution = sectionBody(tech, ["宪法检查", "宪法门禁", "Constitution Check"]) ?? "";
  const complexity = sectionBody(tech, ["复杂度跟踪", "Complexity Tracking"]) ?? "";
  const uncheckedPrinciples = constitution
    .split(/\r?\n/)
    .filter((line) => /^\s*-\s*\[ \]/.test(line));
  const complexityEmpty = /^(无|不适用|none|n\/a)[。.]?$/i.test(complexity.trim());
  if (uncheckedPrinciples.length > 0 && complexityEmpty) {
    addFinding(
      findings,
      counters,
      "Inconsistency",
      "HIGH",
      `${name}/TECH.md`,
      `宪法检查有 ${uncheckedPrinciples.length} 项未通过，但复杂度跟踪为“无”`,
      "在复杂度跟踪中说明例外，或调整方案",
    );
  }

  if (status === "已实现") {
    const acceptance = sectionBody(product, ["验收标准", "Acceptance criteria"]) ?? "";
    const uncheckedAcceptance = acceptance
      .split(/\r?\n/)
      .filter((line) => /^\s*-\s*\[ \]/.test(line)).length;
    if (uncheckedAcceptance > 0) {
      addFinding(
        findings,
        counters,
        "Coverage",
        "HIGH",
        `${name}/PRODUCT.md`,
        `已实现规格仍有 ${uncheckedAcceptance} 条未勾选验收标准`,
        "补齐验证或把状态改回草稿",
      );
    }
  }

  const plain = stripCode(product) + "\n" + stripCode(tech);
  for (const [chinese, english] of TERM_PAIRS) {
    const hasChinese = plain.includes(chinese);
    const hasEnglish = new RegExp(`\\b${english}\\b`, "i").test(plain);
    if (hasChinese && hasEnglish) {
      addFinding(
        findings,
        counters,
        "Inconsistency",
        "LOW",
        name,
        `同一概念同时使用“${chinese}”与“${english}”`,
        "选定一个术语并在全篇统一",
      );
    }
  }
}

export function analyzeSpecs(specsDir, options = {}) {
  if (!existsSync(specsDir)) {
    return [{ id: "A1", category: "Ambiguity", severity: "HIGH", location: specsDir, summary: "目录不存在", recommendation: "检查路径" }];
  }
  const findings = [];
  const counters = {};
  const specs = readdirSync(specsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
    .map((entry) => entry.name)
    .filter((name) => !options.spec || name === options.spec)
    .sort();
  for (const name of specs) {
    analyzeSpec(specsDir, name, findings, counters);
  }
  return findings.sort(
    (left, right) =>
      SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity] ||
      left.location.localeCompare(right.location),
  );
}

export function formatReport(findings, specCount) {
  if (findings.length === 0) {
    return [
      "## Specification Analysis Report",
      "",
      "No findings.",
      "",
      "## Metrics",
      "",
      `- Specs checked: ${specCount}`,
      "- Findings: 0",
      "- CRITICAL: 0",
      "- HIGH: 0",
      "- MEDIUM: 0",
      "- LOW: 0",
    ].join("\n");
  }
  const rows = findings.map(
    (finding) =>
      `| ${finding.id} | ${finding.category} | ${finding.severity} | ${finding.location} | ${finding.summary} | ${finding.recommendation} |`,
  );
  const counts = findings.reduce((accumulator, finding) => {
    accumulator[finding.severity] = (accumulator[finding.severity] ?? 0) + 1;
    return accumulator;
  }, {});
  return [
    "## Specification Analysis Report",
    "",
    "| ID | Category | Severity | Location | Summary | Recommendation |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "## Metrics",
    "",
    `- Specs checked: ${specCount}`,
    `- Findings: ${findings.length}`,
    `- CRITICAL: ${counts.CRITICAL ?? 0}`,
    `- HIGH: ${counts.HIGH ?? 0}`,
    `- MEDIUM: ${counts.MEDIUM ?? 0}`,
    `- LOW: ${counts.LOW ?? 0}`,
  ].join("\n");
}

const invokedDirectly =
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href.toLowerCase() ===
    pathToFileURL(fileURLToPath(import.meta.url)).href.toLowerCase();

if (invokedDirectly) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const specIndex = process.argv.indexOf("--spec");
  const options = {
    spec: specIndex === -1 ? undefined : process.argv[specIndex + 1],
  };
  const specsDir = join(root, "docs/specs");
  const findings = analyzeSpecs(specsDir, options);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(findings, null, 2));
  } else {
    const specCount = readdirSync(specsDir, { withFileTypes: true }).filter(
      (entry) => entry.isDirectory() && !entry.name.startsWith("_"),
    ).length;
    console.log(formatReport(findings, specCount));
  }
  const blocking = findings.filter(
    (finding) => finding.severity === "CRITICAL" || finding.severity === "HIGH",
  );
  if (process.argv.includes("--strict") && blocking.length > 0) process.exit(1);
}
