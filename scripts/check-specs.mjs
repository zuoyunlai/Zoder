#!/usr/bin/env node
// Validates docs/specs/<id>/{PRODUCT,TECH,TASKS}.md and checklists.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PRODUCT_SECTIONS = [
  { label: "Goals", aliases: ["Goals", "目标"] },
  { label: "Non-goals", aliases: ["Non-goals", "非目标"] },
  {
    label: "Functional requirements",
    aliases: ["Functional requirements", "功能需求", "功能要求"],
  },
  { label: "Acceptance criteria", aliases: ["Acceptance criteria", "验收标准"] },
  {
    label: "Success criteria",
    aliases: ["Success criteria", "成功标准", "成功指标"],
  },
  { label: "Invariants", aliases: ["Invariants", "不变量"] },
];

const TECH_SECTIONS = [
  { label: "Current state", aliases: ["Current state", "现状代码", "现状"] },
  { label: "Design", aliases: ["Design", "方案要点", "方案"] },
  { label: "Risks", aliases: ["Risks", "风险"] },
  { label: "Test plan", aliases: ["Test plan", "测试", "测试计划"] },
  { label: "Rollback", aliases: ["Rollback", "回滚"] },
  {
    label: "Constitution Check",
    aliases: ["Constitution Check", "宪法检查", "宪法门禁"],
  },
  {
    label: "Complexity Tracking",
    aliases: ["Complexity Tracking", "复杂度跟踪"],
  },
];

const STATUS_VALUES = new Set(["草稿", "待批准", "已实现", "暂缓", "Draft", "Approved", "Implemented", "Deferred"]);
const ID_RE = /\b(?:FR|NFR|AC|SC)-\d{3}\b/g;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function headings(text) {
  const result = [];
  const re = /^(#{1,6})\s+(.+?)\s*$/gm;
  let match;
  while ((match = re.exec(text))) {
    result.push({
      level: match[1].length,
      title: match[2].trim(),
      index: match.index,
      end: match.index + match[0].length,
    });
  }
  return result;
}

export function sectionBody(text, aliases) {
  const list = headings(text);
  for (let index = 0; index < list.length; index += 1) {
    const heading = list[index];
    if (!aliases.includes(heading.title)) continue;
    let end = text.length;
    for (let next = index + 1; next < list.length; next += 1) {
      if (list[next].level <= heading.level) {
        end = list[next].index;
        break;
      }
    }
    return text.slice(heading.end, end).trim();
  }
  return null;
}

export function parseDefinitions(body, prefix) {
  if (!body) return [];
  const lines = body.split(/\r?\n/);
  const re = new RegExp(
    `^\\s*-\\s*(?:\\[[ xX]\\]\\s*)?(?:\\*\\*)?(${prefix}-\\d{3})(?:\\*\\*)?\\s*(?:[（(]([^）)]*)[）)])?\\s*[：:]\\s*(.*)$`,
  );
  const result = [];
  for (const line of lines) {
    const match = line.match(re);
    if (!match) continue;
    result.push({
      id: match[1],
      meta: match[2] ?? "",
      text: match[3].trim(),
      raw: line.trim(),
    });
  }
  return result;
}

export function extractRefs(text) {
  return [...text.matchAll(ID_RE)].map((match) => match[0]);
}

function checkSections(file, text, sections, error) {
  for (const section of sections) {
    if (sectionBody(text, section.aliases) === null) {
      error(`${file}: missing ## ${section.label}`);
    }
  }
}

function checkDuplicateIds(file, definitions, error) {
  const seen = new Set();
  for (const definition of definitions) {
    if (seen.has(definition.id)) {
      error(`${file}: duplicate id ${definition.id}`);
    }
    seen.add(definition.id);
  }
}

function checkProductQuality(specsDir, name, product, error, warning) {
  const file = `${name}/PRODUCT.md`;
  const statusMatch = product.match(/^-\s*状态[：:]\s*(\S+)/m);
  const status = statusMatch?.[1];
  if (!statusMatch) {
    error(`${file}: missing "- 状态：..." line`);
  } else if (!STATUS_VALUES.has(status)) {
    error(`${file}: unknown status "${status}" (expected 草稿/待批准/已实现/暂缓)`);
  }

  const fr = parseDefinitions(sectionBody(product, ["功能需求", "功能要求", "Functional requirements"]), "FR");
  const nfr = parseDefinitions(sectionBody(product, ["功能需求", "功能要求", "Functional requirements"]), "NFR");
  const ac = parseDefinitions(sectionBody(product, ["验收标准", "Acceptance criteria"]), "AC");
  const sc = parseDefinitions(sectionBody(product, ["成功标准", "成功指标", "Success criteria"]), "SC");

  if (fr.length === 0) error(`${file}: no FR-### definitions in 功能需求`);
  if (ac.length === 0) error(`${file}: no AC-### definitions in 验收标准`);
  if (sc.length === 0) error(`${file}: no SC-### definitions in 成功标准`);

  checkDuplicateIds(file, fr, error);
  checkDuplicateIds(file, nfr, error);
  checkDuplicateIds(file, ac, error);
  checkDuplicateIds(file, sc, error);

  const requirements = new Map();
  for (const definition of [...fr, ...nfr]) requirements.set(definition.id, definition);

  const covered = new Set();
  for (const definition of ac) {
    const refs = extractRefs(`${definition.meta} ${definition.text}`).filter(
      (ref) => ref.startsWith("FR-") || ref.startsWith("NFR-"),
    );
    if (refs.length === 0) {
      error(`${file}: ${definition.id} does not reference any FR-/NFR- id`);
    }
    for (const ref of refs) {
      if (!requirements.has(ref)) {
        error(`${file}: ${definition.id} references unknown ${ref}`);
      }
      covered.add(ref);
    }
  }
  for (const id of requirements.keys()) {
    if (!covered.has(id)) {
      error(`${file}: ${id} has no acceptance criterion (referenced by an AC-###)`);
    }
  }

  for (const definition of sc) {
    if (!/\d/.test(definition.text) && !/\[(?:非构建型|non-buildable)\]/i.test(definition.text)) {
      error(`${file}: ${definition.id} has no measurable value (digit or [非构建型])`);
    }
  }

  const clarifications = [...product.matchAll(/\[NEEDS CLARIFICATION[^\]]*\]/gi)];
  if (clarifications.length > 3) {
    error(`${file}: ${clarifications.length} [NEEDS CLARIFICATION] markers (max 3)`);
  }
  if (status === "已实现" && clarifications.length > 0) {
    error(`${file}: implemented spec still has [NEEDS CLARIFICATION] markers`);
  }
  if (status !== "已实现" && clarifications.length > 0) {
    warning(`${file}: ${clarifications.length} unresolved [NEEDS CLARIFICATION] marker(s)`);
  }

  if (status === "已实现") {
    const acceptance = sectionBody(product, ["验收标准", "Acceptance criteria"]) ?? "";
    const unchecked = acceptance.split(/\r?\n/).filter((line) => /^\s*-\s*\[ \]/.test(line));
    if (unchecked.length > 0) {
      error(`${file}: implemented spec has ${unchecked.length} unchecked acceptance item(s)`);
    }
  }

  const tasksPath = join(specsDir, name, "TASKS.md");
  if (existsSync(tasksPath)) {
    const tasks = readFileSync(tasksPath, "utf8");
    const taskIds = new Set();
    const taskRefs = new Set();
    for (const line of tasks.split(/\r?\n/)) {
      const match = line.match(/^\s*-\s*\[[ xX]\]\s*(T\d{3})\s+(.*)$/);
      if (!match) continue;
      const [, id, rest] = match;
      if (taskIds.has(id)) error(`${name}/TASKS.md: duplicate task id ${id}`);
      taskIds.add(id);
      const refs = extractRefs(rest);
      if (refs.length === 0) {
        error(`${name}/TASKS.md: ${id} does not reference any FR-/NFR- id`);
      }
      for (const ref of refs) {
        if (!requirements.has(ref)) {
          error(`${name}/TASKS.md: ${id} references unknown ${ref}`);
        }
        taskRefs.add(ref);
      }
    }
    if (taskIds.size === 0) {
      warning(`${name}/TASKS.md: no T### task lines found`);
    }
  }

  const checklistDir = join(specsDir, name, "checklists");
  if (existsSync(checklistDir)) {
    for (const entry of readdirSync(checklistDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const text = readFileSync(join(checklistDir, entry.name), "utf8");
      const unchecked = text.split(/\r?\n/).filter((line) => /^\s*-\s*\[ \]/.test(line));
      if (unchecked.length === 0) continue;
      const message = `${name}/checklists/${entry.name}: ${unchecked.length} unchecked item(s)`;
      if (status === "已实现") error(message);
      else warning(message);
    }
  }
}

function checkTechQuality(name, tech, error) {
  const file = `${name}/TECH.md`;
  for (const [label, aliases] of [
    ["Constitution Check", ["宪法检查", "宪法门禁", "Constitution Check"]],
    ["Complexity Tracking", ["复杂度跟踪", "Complexity Tracking"]],
  ]) {
    const body = sectionBody(tech, aliases);
    if (body === null) {
      error(`${file}: missing ## ${label}`);
      continue;
    }
    if (body.length === 0) {
      error(`${file}: ## ${label} is empty`);
    }
  }
}

function validateSpec(specsDir, name, findings, options) {
  const error = (message) => findings.push({ level: "error", message });
  const warning = (message) => findings.push({ level: "warning", message });
  const productPath = join(specsDir, name, "PRODUCT.md");
  const techPath = join(specsDir, name, "TECH.md");

  if (!existsSync(productPath)) {
    error(`${name}: missing PRODUCT.md`);
  }
  if (!existsSync(techPath)) {
    error(`${name}: missing TECH.md`);
  }
  if (!existsSync(productPath) || !existsSync(techPath)) return;

  const product = readFileSync(productPath, "utf8");
  const tech = readFileSync(techPath, "utf8");

  checkSections(`${name}/PRODUCT.md`, product, PRODUCT_SECTIONS, error);
  checkSections(`${name}/TECH.md`, tech, TECH_SECTIONS, error);
  if (options.structureOnly) return;

  checkProductQuality(specsDir, name, product, error, warning);
  checkTechQuality(name, tech, error);
}

export function validateSpecs(specsDir, options = {}) {
  if (!existsSync(specsDir)) {
    return [{ level: "error", message: `${specsDir}: not found` }];
  }
  const findings = [];
  const specs = readdirSync(specsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
    .map((entry) => entry.name)
    .sort();
  for (const name of specs) {
    validateSpec(specsDir, name, findings, options);
  }
  return findings;
}

const invokedDirectly =
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href.toLowerCase() ===
    pathToFileURL(fileURLToPath(import.meta.url)).href.toLowerCase();

if (invokedDirectly) {
  const options = {
    structureOnly: process.argv.includes("--structure-only"),
    warningsAsErrors: process.argv.includes("--warnings-as-errors"),
  };
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const findings = validateSpecs(join(root, "docs/specs"), options);
  for (const finding of findings) {
    const output = finding.level === "error" ? console.error : console.warn;
    output(`${finding.level}: ${finding.message}`);
  }
  const blocking = findings.filter(
    (finding) => finding.level === "error" || (options.warningsAsErrors && finding.level === "warning"),
  );
  if (blocking.length > 0) process.exit(1);
  console.log(`specs ok (${findings.length} findings)`);
}
