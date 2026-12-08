export interface SkillEntry {
  type: string;
  name: string;
  description: string;
  content: string;
  path: string;
  global: boolean;
  writable: boolean;
  supportingFiles?: string[];
  properties?: Record<string, unknown>;
}

export interface SkillInput {
  name: string;
  description: string;
  content: string;
  global: boolean;
}

export type SkillLintLevel = "error" | "warning";

export interface SkillLintIssue {
  level: SkillLintLevel;
  field: "name" | "description" | "content";
  message: string;
}

const WORKFLOW_WORDS =
  /(步骤|流程|第[一二三四五]步|首先|然后|最后|step\s*\d|first,|then|workflow)/i;
const TRIGGER_PREFIX = /^(当|用于|需要|Use when|Use this when|when\b)/i;
const TOOL_NAMES = /\b(load_skill|read_file|write_file|apply_patch|bash|shell)\b/i;

export function lintSkill(
  input: Pick<SkillInput, "name" | "description" | "content">,
): SkillLintIssue[] {
  const issues: SkillLintIssue[] = [];
  const name = input.name.trim();
  const description = input.description.trim();
  const content = input.content.trim();

  if (!name) {
    issues.push({
      level: "error",
      field: "name",
      message: "技能名称不能为空",
    });
  } else if (!/^[A-Za-z0-9-]+$/.test(name)) {
    issues.push({
      level: "warning",
      field: "name",
      message: "技能名称建议只使用字母、数字和连字符",
    });
  }

  if (!description) {
    issues.push({
      level: "warning",
      field: "description",
      message: "建议填写描述，模型靠描述判断何时加载",
    });
  } else {
    if (description.length > 1024) {
      issues.push({
        level: "warning",
        field: "description",
        message: "描述过长，建议控制在 1024 字符以内",
      });
    }
    if (WORKFLOW_WORDS.test(description)) {
      issues.push({
        level: "warning",
        field: "description",
        message: "描述只写何时使用，不要总结流程",
      });
    } else if (!TRIGGER_PREFIX.test(description)) {
      issues.push({
        level: "warning",
        field: "description",
        message: "描述建议以“当…时使用”开头，写清触发条件",
      });
    }
  }

  if (!content) {
    issues.push({
      level: "error",
      field: "content",
      message: "技能内容不能为空",
    });
  } else {
    if (content.split("\n").length > 300) {
      issues.push({
        level: "warning",
        field: "content",
        message: "技能内容较长，建议拆分到支持文件",
      });
    }
    if (TOOL_NAMES.test(content)) {
      issues.push({
        level: "warning",
        field: "content",
        message: "技能正文建议描述动作而不是具体工具名，便于跨后端复用",
      });
    }
  }

  return issues;
}

export interface SkillMeta {
  userInvocable: boolean;
  modelInvocable: boolean;
  argumentHint: string | null;
  allowedTools: string[];
  disallowedTools: string[];
  paths: string[];
  model: string | null;
  effort: string | null;
  fork: boolean;
  agent: string | null;
}

export type SkillFieldSupport = "enforced" | "stored" | "ignored";

const FIELD_SUPPORT: Record<string, SkillFieldSupport> = {
  name: "enforced",
  description: "enforced",
  "argument-hint": "enforced",
  "user-invocable": "enforced",
  "disable-model-invocation": "enforced",
  "allowed-tools": "enforced",
  "disallowed-tools": "enforced",
  paths: "enforced",
  model: "enforced",
  effort: "enforced",
  context: "enforced",
  agent: "enforced",
};

export function skillFieldSupport(field: string): SkillFieldSupport {
  return FIELD_SUPPORT[field] ?? "ignored";
}

function readBoolean(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
    return null;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(normalized)) return true;
    if (["false", "0", "no", "off"].includes(normalized)) return false;
  }
  return null;
}

function readString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

// Tool names may contain spaces inside parentheses, e.g. Bash(git status:*).
function splitOutsideParens(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of value) {
    if (char === "(") depth += 1;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && (char === "," || /\s/.test(char))) {
      if (current.trim()) parts.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function readList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) =>
      typeof item === "string" ? splitOutsideParens(item) : [],
    );
  }
  if (typeof value === "string") return splitOutsideParens(value);
  return [];
}

export function skillMeta(
  entry: Pick<SkillEntry, "properties">,
): SkillMeta {
  const properties = entry.properties ?? {};
  return {
    userInvocable: readBoolean(properties["user-invocable"]) ?? true,
    modelInvocable:
      !(readBoolean(properties["disable-model-invocation"]) ?? false),
    argumentHint: readString(properties["argument-hint"]),
    allowedTools: readList(properties["allowed-tools"]),
    disallowedTools: readList(properties["disallowed-tools"]),
    paths: readList(properties["paths"]),
    model: readString(properties.model),
    effort: readString(properties.effort),
    fork: readString(properties.context) === "fork",
    agent: readString(properties.agent),
  };
}

export function filterUserInvocableCommands<T extends { name: string }>(
  commands: T[],
  skills: SkillEntry[],
): T[] {
  if (skills.length === 0) return commands;
  const hidden = new Set<string>();
  for (const skill of skills) {
    if (skillMeta(skill).userInvocable) continue;
    hidden.add(skill.name);
    hidden.add(skill.name.split(":").pop() ?? skill.name);
  }
  if (hidden.size === 0) return commands;
  return commands.filter((command) => {
    if (hidden.has(command.name)) return false;
    const short = command.name.split(":").pop() ?? command.name;
    return !hidden.has(short);
  });
}
