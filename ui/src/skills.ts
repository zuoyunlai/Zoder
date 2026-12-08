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
  "allowed-tools": "stored",
  "disallowed-tools": "stored",
  paths: "enforced",
  model: "stored",
  effort: "stored",
  context: "stored",
  agent: "stored",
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
