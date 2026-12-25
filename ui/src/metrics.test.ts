import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearLocalMetrics,
  getLocalMetrics,
  parseMetrics,
  recordApproval,
  recordCollaborationTasks,
  recordSessionCreated,
  recordTurnCompleted,
  recordTurnFailed,
  resetMetricsForTests,
  subscribeLocalMetrics,
} from "./metrics";

describe("local metrics (differentiation-visibility FR-008)", () => {
  beforeEach(() => {
    localStorage.clear();
    resetMetricsForTests();
  });

  it("records turns, backends, approvals, tokens, cost and sessions", () => {
    const base = Date.now();
    recordTurnCompleted({
      backendId: "bundled",
      totalTokens: 1200,
      costUsd: 0.02,
      costKnown: true,
      now: base + 1_000,
    });
    recordTurnCompleted({
      backendId: "claude",
      totalTokens: 800,
      costUsd: 0,
      costKnown: false,
      now: base + 2_000,
    });
    recordTurnFailed();
    recordSessionCreated();
    recordApproval(true);
    recordApproval(false);
    recordApproval(false);
    recordCollaborationTasks(2);

    const snapshot = getLocalMetrics();
    expect(snapshot.turnsCompleted).toBe(2);
    expect(snapshot.turnsFailed).toBe(1);
    expect(snapshot.sessionsCreated).toBe(1);
    expect(snapshot.backends).toEqual({ bundled: 1, claude: 1 });
    expect(snapshot.approvalsAllowed).toBe(1);
    expect(snapshot.approvalsDenied).toBe(2);
    expect(snapshot.totalTokens).toBe(2000);
    expect(snapshot.costUsd).toBeCloseTo(0.02);
    expect(snapshot.costKnown).toBe(false);
    expect(snapshot.collaborationTasks).toBe(2);
    expect(snapshot.firstTaskMs).toBeGreaterThan(0);
  });

  it("persists in the versioned envelope, notifies listeners and clears", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeLocalMetrics(listener);
    recordApproval(true);
    expect(listener).toHaveBeenCalledTimes(1);
    const stored = JSON.parse(localStorage.getItem("zoder.metrics") ?? "{}");
    expect(stored.version).toBe(1);
    expect(stored.value.approvalsAllowed).toBe(1);

    // A fresh module read (simulated by dropping the cache) sees the saved data.
    resetMetricsForTests();
    expect(getLocalMetrics().approvalsAllowed).toBe(1);

    clearLocalMetrics();
    expect(getLocalMetrics().turnsCompleted).toBe(0);
    expect(getLocalMetrics().approvalsAllowed).toBe(0);
    unsubscribe();
  });

  it("sanitizes corrupt or oversized values", () => {
    expect(parseMetrics("not an object")).toBeUndefined();
    const parsed = parseMetrics({
      installedAt: -5,
      firstTaskMs: "x",
      turnsCompleted: 3,
      turnsFailed: Number.POSITIVE_INFINITY,
      backends: { a: -1, b: 2, c: "x" },
      costKnown: false,
    });
    expect(parsed?.turnsCompleted).toBe(3);
    expect(parsed?.turnsFailed).toBe(0);
    expect(parsed?.firstTaskMs).toBeNull();
    expect(parsed?.backends).toEqual({ b: 2 });
    expect(parsed?.costKnown).toBe(false);
  });
});
