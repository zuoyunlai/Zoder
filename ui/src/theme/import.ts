import type { ThemeRegistry } from "./types";
import {
  ThemeValidationError,
  isSupportedVariable,
  validateTheme,
  validateVariable,
} from "./validate";

export interface ThemeImportResult {
  theme: ThemeRegistry;
  ignored: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isDerivedTracking(name: string, value: string): boolean {
  return name.startsWith("--tracking-") && value.trim().startsWith("calc(");
}

export function normalizeTheme(input: unknown): ThemeImportResult {
  if (!isRecord(input)) {
    throw new ThemeValidationError(["theme must be an object"]);
  }

  const rawCssVars = input.cssVars;
  if (!isRecord(rawCssVars)) {
    throw new ThemeValidationError(["cssVars must be an object"]);
  }

  const issues: string[] = [];
  const ignored = new Set<string>();
  const theme: ThemeRegistry = { cssVars: {} };
  if (typeof input.name === "string") {
    theme.name = input.name;
  }

  for (const section of ["theme", "light", "dark"] as const) {
    const variables = rawCssVars[section];
    if (variables === undefined) continue;
    if (!isRecord(variables)) {
      issues.push(`cssVars.${section} must be an object`);
      continue;
    }

    const accepted: Record<string, string> = {};
    for (const [rawName, value] of Object.entries(variables)) {
      if (rawName === "css" || rawName === "html") continue;

      const name = rawName.startsWith("--") ? rawName : `--${rawName}`;
      if (!isSupportedVariable(name)) {
        ignored.add(name);
        continue;
      }
      if (typeof value !== "string") {
        issues.push(`cssVars.${section}.${name} must be a string`);
        continue;
      }
      if (isDerivedTracking(name, value)) {
        ignored.add(name);
        continue;
      }

      const valueIssues: string[] = [];
      validateVariable(name, value, `cssVars.${section}.${name}`, valueIssues);
      if (valueIssues.length > 0) {
        issues.push(...valueIssues);
        continue;
      }
      accepted[name] = value;
    }

    if (Object.keys(accepted).length > 0) {
      theme.cssVars[section] = accepted;
    }
  }

  if (issues.length > 0) {
    throw new ThemeValidationError(issues);
  }
  if (Object.keys(theme.cssVars).length === 0) {
    throw new ThemeValidationError(["theme contains no supported variables"]);
  }

  return { theme: validateTheme(theme), ignored: [...ignored].sort() };
}
