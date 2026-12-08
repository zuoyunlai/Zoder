import { describe, expect, it } from "vitest";
import { evaluateGuardrails } from "./guardrails";

const base = {
  enabled: true,
  contextPercent: 10,
  sessionCostUsd: 0,
  turnCostUsd: 0,
  sessionBudgetUsd: null,
  turnBudgetUsd: null,
};

describe("evaluateGuardrails", () => {
  it("returns nothing when disabled", () => {
    expect(
      evaluateGuardrails({
        ...base,
        enabled: false,
        contextPercent: 100,
        sessionCostUsd: 10,
        sessionBudgetUsd: 1,
      }),
    ).toEqual([]);
  });

  it("warns when context reaches the critical zone", () => {
    expect(evaluateGuardrails({ ...base, contextPercent: 59 })).toEqual([]);
    expect(evaluateGuardrails({ ...base, contextPercent: 60 })).toEqual([
      { kind: "context-critical", severity: "critical" },
    ]);
  });

  it("warns and escalates when the session budget is exceeded", () => {
    expect(
      evaluateGuardrails({
        ...base,
        sessionCostUsd: 4.9,
        sessionBudgetUsd: 5,
      }),
    ).toEqual([]);
    expect(
      evaluateGuardrails({
        ...base,
        sessionCostUsd: 5,
        sessionBudgetUsd: 5,
      }),
    ).toEqual([{ kind: "session-budget", severity: "warning" }]);
    expect(
      evaluateGuardrails({
        ...base,
        sessionCostUsd: 7.5,
        sessionBudgetUsd: 5,
      }),
    ).toEqual([{ kind: "session-budget", severity: "critical" }]);
  });

  it("warns and escalates when the turn budget is exceeded", () => {
    expect(
      evaluateGuardrails({
        ...base,
        turnCostUsd: 0.4,
        turnBudgetUsd: 0.5,
      }),
    ).toEqual([]);
    expect(
      evaluateGuardrails({
        ...base,
        turnCostUsd: 0.5,
        turnBudgetUsd: 0.5,
      }),
    ).toEqual([{ kind: "turn-budget", severity: "warning" }]);
    expect(
      evaluateGuardrails({
        ...base,
        turnCostUsd: 1,
        turnBudgetUsd: 0.5,
      }),
    ).toEqual([{ kind: "turn-budget", severity: "critical" }]);
  });

  it("does not evaluate budgets when cost is unknown", () => {
    expect(
      evaluateGuardrails({
        ...base,
        sessionCostUsd: null,
        turnCostUsd: null,
        sessionBudgetUsd: 1,
        turnBudgetUsd: 1,
      }),
    ).toEqual([]);
  });

  it("accepts a custom context critical threshold", () => {
    expect(
      evaluateGuardrails(
        { ...base, contextPercent: 80 },
        { contextCriticalPercent: 85 },
      ),
    ).toEqual([]);
  });
});
