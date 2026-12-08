export interface SpecDefinition {
  id: string;
  meta: string;
  text: string;
  line: number;
}

export interface SpecCheckbox {
  text: string;
  checked: boolean;
  line: number;
}

export interface SpecTask {
  id: string;
  text: string;
  checked: boolean;
  refs: string[];
  line: number;
}

export interface SpecPhase {
  title: string;
  tasks: SpecTask[];
}

export interface SpecDocuments {
  product: string | null;
  tech: string | null;
  tasks: string | null;
}

export interface SpecSummary {
  id: string;
  status: string | null;
  product: {
    goals: string | null;
    nonGoals: string | null;
    invariants: string | null;
    assumptions: string | null;
    requirements: SpecDefinition[];
    acceptance: SpecDefinition[];
    success: SpecDefinition[];
    coverage: Record<string, string[]>;
    clarifications: number;
  };
  tech: {
    constitution: {
      checked: number;
      unchecked: number;
      items: SpecCheckbox[];
    };
    complexity: string | null;
  };
  tasks: {
    done: number;
    total: number;
    phases: SpecPhase[];
  };
}

interface ParsedSection {
  title: string;
  body: string;
  bodyStart: number;
}

const PRODUCT_FILE = "PRODUCT.md";
const TECH_FILE = "TECH.md";
const TASKS_FILE = "TASKS.md";

export function specIdFromPath(path: string | null | undefined): string | null {
  if (!path) return null;
  const normalized = path.replace(/\\/g, "/");
  const match = normalized.match(
    /(?:^|\/)docs\/specs\/([^/]+)\/(?:PRODUCT|TECH|TASKS)\.md$/,
  );
  return match?.[1] ?? null;
}

export function specFilePaths(id: string): {
  product: string;
  tech: string;
  tasks: string;
} {
  return {
    product: `docs/specs/${id}/${PRODUCT_FILE}`,
    tech: `docs/specs/${id}/${TECH_FILE}`,
    tasks: `docs/specs/${id}/${TASKS_FILE}`,
  };
}

export function specFileKind(
  path: string | null | undefined,
): "product" | "tech" | "tasks" | null {
  if (!path) return null;
  const normalized = path.replace(/\\/g, "/");
  if (normalized.endsWith(`/${PRODUCT_FILE}`)) return "product";
  if (normalized.endsWith(`/${TECH_FILE}`)) return "tech";
  if (normalized.endsWith(`/${TASKS_FILE}`)) return "tasks";
  return null;
}

function parseSections(text: string): ParsedSection[] {
  const lines = text.split(/\r?\n/);
  const sections: ParsedSection[] = [];
  let current: { title: string; body: string[]; bodyStart: number } | null = null;
  for (const [index, line] of lines.entries()) {
    const heading = line.match(/^#{1,6}\s+(.+?)\s*$/);
    if (heading) {
      if (current) {
        sections.push({
          title: current.title,
          body: current.body.join("\n"),
          bodyStart: current.bodyStart,
        });
      }
      current = {
        title: heading[1].trim(),
        body: [],
        bodyStart: index + 2,
      };
      continue;
    }
    if (current) current.body.push(line);
  }
  if (current) {
    sections.push({
      title: current.title,
      body: current.body.join("\n"),
      bodyStart: current.bodyStart,
    });
  }
  return sections;
}

function findSection(
  sections: ParsedSection[],
  aliases: string[],
): ParsedSection | null {
  return sections.find((section) => aliases.includes(section.title)) ?? null;
}

function parseDefinitions(
  section: ParsedSection | null,
  prefix: string,
): SpecDefinition[] {
  if (!section) return [];
  const pattern = new RegExp(
    `^\\s*-\\s*(?:\\[[ xX]\\]\\s*)?(?:\\*\\*)?(${prefix}-\\d{3})(?:\\*\\*)?\\s*(?:[（(]([^）)]*)[）)])?\\s*[：:]\\s*(.*)$`,
  );
  return section.body.split(/\r?\n/).flatMap((line, index) => {
    const match = line.match(pattern);
    if (!match) return [];
    return [
      {
        id: match[1],
        meta: match[2] ?? "",
        text: match[3].trim(),
        line: section.bodyStart + index,
      },
    ];
  });
}

function parseCheckboxes(section: ParsedSection | null): SpecCheckbox[] {
  if (!section) return [];
  return section.body.split(/\r?\n/).flatMap((line, index) => {
    const match = line.match(/^\s*-\s*\[([ xX])\]\s*(.*)$/);
    if (!match) return [];
    return [
      {
        text: match[2].trim(),
        checked: match[1].toLowerCase() === "x",
        line: section.bodyStart + index,
      },
    ];
  });
}

function parseTasks(text: string | null): {
  done: number;
  total: number;
  phases: SpecPhase[];
} {
  if (!text) return { done: 0, total: 0, phases: [] };
  const sections = parseSections(text);
  const phaseSections = sections.filter((section) =>
    /^(?:Phase\b|阶段)/i.test(section.title),
  );
  const targets =
    phaseSections.length > 0
      ? phaseSections.map((section) => ({
          title: section.title,
          body: section.body,
          bodyStart: section.bodyStart,
        }))
      : [{ title: "任务", body: text, bodyStart: 1 }];

  let done = 0;
  let total = 0;
  const phases = targets.map((target) => {
    const tasks = target.body.split(/\r?\n/).flatMap((line, index) => {
      const match = line.match(/^\s*-\s*\[([ xX])\]\s*(T\d{3})\s+(.*)$/);
      if (!match) return [];
      const checked = match[1].toLowerCase() === "x";
      total += 1;
      if (checked) done += 1;
      return [
        {
          id: match[2],
          text: match[3].replace(/^(?:\[[^\]]+\]\s*)+/, "").trim(),
          checked,
          refs: match[3].match(/\b(?:FR|NFR)-\d{3}\b/g) ?? [],
          line: target.bodyStart + index,
        },
      ];
    });
    return { title: target.title, tasks };
  });

  return {
    done,
    total,
    phases: phases.filter((phase) => phase.tasks.length > 0),
  };
}

export function parseSpec(id: string, documents: SpecDocuments): SpecSummary {
  const productText = documents.product ?? "";
  const techText = documents.tech ?? "";
  const productSections = parseSections(productText);
  const techSections = parseSections(techText);

  const requirementSection = findSection(productSections, [
    "功能需求",
    "功能要求",
    "Functional requirements",
  ]);
  const acceptanceSection = findSection(productSections, [
    "验收标准",
    "Acceptance criteria",
  ]);
  const successSection = findSection(productSections, [
    "成功标准",
    "成功指标",
    "Success criteria",
  ]);

  const requirements = [
    ...parseDefinitions(requirementSection, "FR"),
    ...parseDefinitions(requirementSection, "NFR"),
  ];
  const acceptance = parseDefinitions(acceptanceSection, "AC");
  const success = parseDefinitions(successSection, "SC");

  const coverage: Record<string, string[]> = {};
  for (const definition of acceptance) {
    const refs =
      `${definition.meta} ${definition.text}`.match(/\b(?:FR|NFR)-\d{3}\b/g) ??
      [];
    for (const ref of refs) {
      (coverage[ref] ??= []).push(definition.id);
    }
  }

  const constitutionSection = findSection(techSections, [
    "宪法检查",
    "宪法门禁",
    "Constitution Check",
  ]);
  const constitutionItems = parseCheckboxes(constitutionSection);
  const complexitySection = findSection(techSections, [
    "复杂度跟踪",
    "Complexity Tracking",
  ]);

  return {
    id,
    status: productText.match(/^-\s*状态[：:]\s*(\S+)/m)?.[1] ?? null,
    product: {
      goals: findSection(productSections, ["目标", "Goals"])?.body.trim() ?? null,
      nonGoals:
        findSection(productSections, ["非目标", "Non-goals"])?.body.trim() ?? null,
      invariants:
        findSection(productSections, ["不变量", "Invariants"])?.body.trim() ??
        null,
      assumptions:
        findSection(productSections, ["假设", "Assumptions"])?.body.trim() ??
        null,
      requirements,
      acceptance,
      success,
      coverage,
      clarifications: (productText.match(/\[NEEDS CLARIFICATION/gi) ?? []).length,
    },
    tech: {
      constitution: {
        checked: constitutionItems.filter((item) => item.checked).length,
        unchecked: constitutionItems.filter((item) => !item.checked).length,
        items: constitutionItems,
      },
      complexity: complexitySection?.body.trim() ?? null,
    },
    tasks: parseTasks(documents.tasks),
  };
}
