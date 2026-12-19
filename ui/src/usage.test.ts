import { describe, expect, it } from "vitest";
import {
  addMessageUsage,
  addSessionUsage,
  emptyUsageTotals,
  formatCost,
  resetTurn,
} from "./usage";

const message = {
  inputTokens: 1200,
  outputTokens: 340,
  totalTokens: 1540,
  cacheReadTokens: 1000,
  cacheWriteTokens: 20,
  cost: 0.0123,
  costSource: "provider_reported" as const,
  elapsedMs: 4200,
};

describe("addMessageUsage", () => {
  it("accumulates tokens, cost, elapsed and message count", () => {
    const totals = addMessageUsage(emptyUsageTotals(), message);
    expect(totals).toMatchObject({
      input: 1200,
      output: 340,
      total: 1540,
      cacheRead: 1000,
      cacheWrite: 20,
      cost: 0.0123,
      costKnown: true,
      estimated: false,
      elapsedMs: 4200,
      messages: 1,
      compactions: 0,
    });
    expect(totals.cost).toBeCloseTo(0.0123);
  });

  it("marks cost unknown without dropping known cost", () => {
    const first = addMessageUsage(emptyUsageTotals(), message);
    const second = addMessageUsage(first, {
      inputTokens: 10,
      outputTokens: 5,
    });
    expect(second.costKnown).toBe(false);
    expect(second.cost).toBeCloseTo(0.0123);
    expect(second.messages).toBe(2);
  });

  it("tracks estimated cost and compactions", () => {
    const totals = addMessageUsage(emptyUsageTotals(), {
      inputTokens: 100,
      outputTokens: 50,
      cost: 0.5,
      costSource: "estimated",
      isCompaction: true,
    });
    expect(totals.estimated).toBe(true);
    expect(totals.compactions).toBe(1);
    expect(totals.total).toBe(150);
  });

  it("falls back to input + output when total is missing", () => {
    const totals = addMessageUsage(emptyUsageTotals(), {
      inputTokens: 7,
      outputTokens: 3,
    });
    expect(totals.total).toBe(10);
  });
});

describe("addSessionUsage", () => {
  it("tracks session and turn totals independently", () => {
    const first = addSessionUsage(undefined, message);
    const second = addSessionUsage(first, message);
    expect(second.session.messages).toBe(2);
    expect(second.turn.messages).toBe(2);

    const reset = resetTurn(second);
    expect(reset?.session.messages).toBe(2);
    expect(reset?.turn.messages).toBe(0);
    expect(reset?.turn.cost).toBe(0);
  });
});

describe("formatCost", () => {
  it("keeps small amounts readable without false precision", () => {
    expect(formatCost(0.0034)).toBe("$0.0034");
    expect(formatCost(1.234)).toBe("$1.23");
    expect(formatCost(0)).toBe("$0.00");
  });
});

describe("mergeBackendUsage", () => {
  it("marks data present only after a reported usage update and keeps sum", async () => {
    const { EMPTY_BACKEND_USAGE, mergeBackendUsage } = await import("./usage");
    expect(EMPTY_BACKEND_USAGE.hasData).toBe(false);
    const first = mergeBackendUsage(undefined, {
      totalTokens: 100,
      inputTokens: 70,
      outputTokens: 30,
      cost: 0.01,
      costSource: "provider_reported",
    });
    const second = mergeBackendUsage(first, {
      totalTokens: 50,
      inputTokens: 20,
      outputTokens: 30,
      cost: 0.02,
      costSource: "estimated",
    });
    expect(second.hasData).toBe(true);
    expect(second.totals.total).toBe(150);
    expect(second.totals.cost).toBeCloseTo(0.03);
    expect(second.totals.estimated).toBe(true);
  });
});
