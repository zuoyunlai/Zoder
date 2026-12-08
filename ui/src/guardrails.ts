import { CONTEXT_CRITICAL_PERCENT } from "./contextUsage";

export type GuardrailKind =
  | "context-critical"
  | "session-budget"
  | "turn-budget";

export type GuardrailSeverity = "warning" | "critical";

export interface GuardrailWarning {
  kind: GuardrailKind;
  severity: GuardrailSeverity;
}

export interface GuardrailInput {
  enabled: boolean;
  contextPercent: number | null;
  sessionCostUsd: number | null;
  turnCostUsd: number | null;
  sessionBudgetUsd: number | null;
  turnBudgetUsd: number | null;
}

export interface GuardrailOptions {
  contextCriticalPercent?: number;
}

export function evaluateGuardrails(
  input: GuardrailInput,
  options: GuardrailOptions = {},
): GuardrailWarning[] {
  if (!input.enabled) return [];
  const warnings: GuardrailWarning[] = [];
  const criticalPercent =
    options.contextCriticalPercent ?? CONTEXT_CRITICAL_PERCENT;

  if (
    input.contextPercent !== null &&
    Number.isFinite(input.contextPercent) &&
    input.contextPercent >= criticalPercent
  ) {
    warnings.push({ kind: "context-critical", severity: "critical" });
  }

  if (
    input.sessionBudgetUsd !== null &&
    input.sessionBudgetUsd > 0 &&
    input.sessionCostUsd !== null &&
    input.sessionCostUsd >= input.sessionBudgetUsd
  ) {
    warnings.push({
      kind: "session-budget",
      severity:
        input.sessionCostUsd >= input.sessionBudgetUsd * 1.5
          ? "critical"
          : "warning",
    });
  }

  if (
    input.turnBudgetUsd !== null &&
    input.turnBudgetUsd > 0 &&
    input.turnCostUsd !== null &&
    input.turnCostUsd >= input.turnBudgetUsd
  ) {
    warnings.push({
      kind: "turn-budget",
      severity:
        input.turnCostUsd >= input.turnBudgetUsd * 1.5
          ? "critical"
          : "warning",
    });
  }

  return warnings;
}
