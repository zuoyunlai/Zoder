import type { ThemeRegistry } from "./types";

export class ThemeValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`invalid theme: ${issues.join("; ")}`);
    this.name = "ThemeValidationError";
    this.issues = issues;
  }
}

const COLOR_KEYS = new Set([
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--popover-border",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--destructive",
  "--destructive-foreground",
  "--border",
  "--input",
  "--ring",
  "--sidebar",
  "--sidebar-foreground",
  "--sidebar-border",
  "--sidebar-accent",
  "--sidebar-accent-foreground",
]);

const LENGTH_PATTERN = /^\d+(\.\d+)?(rem|px)$/;
const TRACKING_PATTERN = /^-?\d+(\.\d+)?(em|rem)$/;
const FONT_PATTERN = /^[A-Za-z0-9 _,\-"'.一-鿿]+$/;
const SHADOW_PATTERN = /^[A-Za-z0-9.%,\s/()-]+$/;
const FORBIDDEN = /url\(|expression|[;{}<>]/i;

function collectForbiddenKeys(
  value: unknown,
  path: string,
  issues: string[],
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      collectForbiddenKeys(item, `${path}[${index}]`, issues),
    );
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (key === "css" || key === "html") {
      issues.push(`${path}.${key} is not allowed`);
    }
    collectForbiddenKeys(child, `${path}.${key}`, issues);
  }
}

function isColor(value: string): boolean {
  if (!value.startsWith("oklch(") || !value.endsWith(")") || value.length > 100) {
    return false;
  }
  return /^[0-9.%,\s/()deg-]+$/.test(value.slice(6, -1));
}

const SHADOW_BASE_KEYS = new Set([
  "--shadow-color",
  "--shadow-opacity",
  "--shadow-blur",
  "--shadow-spread",
  "--shadow-offset-x",
  "--shadow-offset-y",
]);

export function isSupportedVariable(name: string): boolean {
  if (SHADOW_BASE_KEYS.has(name)) return false;
  return (
    COLOR_KEYS.has(name) ||
    name === "--radius" ||
    name.startsWith("--radius-") ||
    name === "--spacing" ||
    name.startsWith("--spacing-") ||
    name === "--tracking" ||
    name.startsWith("--tracking-") ||
    name === "--font" ||
    name.startsWith("--font-") ||
    name === "--shadow" ||
    name.startsWith("--shadow-")
  );
}

export function validateVariable(
  name: string,
  value: unknown,
  path: string,
  issues: string[],
): void {
  if (typeof value !== "string") {
    issues.push(`${path} must be a string`);
    return;
  }

  if (COLOR_KEYS.has(name)) {
    if (!isColor(value)) issues.push(`${path} must be an oklch() colour`);
    return;
  }

  if (
    name === "--radius" ||
    name.startsWith("--radius-") ||
    name === "--spacing" ||
    name.startsWith("--spacing-")
  ) {
    if (!LENGTH_PATTERN.test(value)) {
      issues.push(`${path} must be a rem or px length`);
    }
    return;
  }

  if (name === "--tracking" || name.startsWith("--tracking-")) {
    if (!TRACKING_PATTERN.test(value)) {
      issues.push(`${path} must be an em or rem length`);
    }
    return;
  }

  if (name === "--font" || name.startsWith("--font-")) {
    if (value.length > 200 || !FONT_PATTERN.test(value)) {
      issues.push(`${path} is not a safe font stack`);
    }
    return;
  }

  if (name === "--shadow" || name.startsWith("--shadow-")) {
    if (!SHADOW_PATTERN.test(value) || FORBIDDEN.test(value)) {
      issues.push(`${path} is not a safe shadow value`);
    }
    return;
  }

  issues.push(`${path} is not a supported theme variable`);
}

export function validateTheme(input: unknown): ThemeRegistry {
  const issues: string[] = [];

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ThemeValidationError(["theme must be an object"]);
  }

  collectForbiddenKeys(input, "theme", issues);

  const record = input as Record<string, unknown>;
  const rawCssVars = record.cssVars;

  if (!rawCssVars || typeof rawCssVars !== "object" || Array.isArray(rawCssVars)) {
    issues.push("cssVars must be an object");
  } else {
    for (const [section, variables] of Object.entries(rawCssVars)) {
      if (section !== "theme" && section !== "light" && section !== "dark") {
        issues.push(`cssVars.${section} is not a supported section`);
        continue;
      }
      if (!variables || typeof variables !== "object" || Array.isArray(variables)) {
        issues.push(`cssVars.${section} must be an object`);
        continue;
      }
      for (const [name, value] of Object.entries(variables)) {
        validateVariable(
          name,
          value,
          `cssVars.${section}.${name}`,
          issues,
        );
      }
    }
  }

  if (issues.length > 0) {
    throw new ThemeValidationError(issues);
  }

  const theme: ThemeRegistry = { cssVars: {} };
  if (typeof record.name === "string") {
    theme.name = record.name;
  }
  for (const section of ["theme", "light", "dark"] as const) {
    const variables = (rawCssVars as Record<string, Record<string, string>>)[
      section
    ];
    if (variables) {
      theme.cssVars[section] = { ...variables };
    }
  }
  return theme;
}
