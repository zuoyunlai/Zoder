import { describe, expect, it } from "vitest";
import { buildDiagnosticsExport, MAX_DIAGNOSTIC_EXPORT_BYTES } from "./diagnosticsExport";
import type { LocalMetrics } from "./metrics";

const metrics: LocalMetrics = {
  installedAt: 1,
  firstTaskMs: 1500,
  turnsCompleted: 2,
  turnsFailed: 0,
  sessionsCreated: 2,
  backends: { bundled: 2 },
  approvalsAllowed: 1,
  approvalsDenied: 1,
  totalTokens: 100,
  costUsd: 0.01,
  costKnown: true,
  collaborationTasks: 0,
};

describe("diagnostics export (differentiation-visibility FR-008 / R2-4)", () => {
  it("includes version, metrics, flags and redacts secrets", () => {
    const secret = `sk-${"a".repeat(30)}`;
    const text = buildDiagnosticsExport({
      report: { system: { appVersion: "0.4.0" }, logs: { cli: `key ${secret}` } },
      metrics,
      features: { MultiBackend: true },
      contract: {
        contractVersion: "1.0.0",
        declared: { version: "1.0.0", capabilities: ["workspace-trust"] },
        capabilities: { "workspace-trust": "full" },
      },
      now: new Date("2026-12-24T00:00:00Z"),
    });
    const parsed = JSON.parse(text);
    expect(parsed.version).toBe(1);
    expect(parsed.exportedAt).toBe("2026-12-24T00:00:00.000Z");
    expect(parsed.metrics.turnsCompleted).toBe(2);
    expect(parsed.features.MultiBackend).toBe(true);
    expect(parsed.contract.contractVersion).toBe("1.0.0");
    expect(parsed.contract.declared.version).toBe("1.0.0");
    expect(parsed.contract.capabilities["workspace-trust"]).toBe("full");
    expect(text).not.toContain(secret);
  });

  it("bounds the package size by dropping log bodies, then diagnostics", () => {
    const huge = {
      system: { appVersion: "0.4.0" },
      logs: { cli: Array.from({ length: 5000 }, () => "x".repeat(200)) },
    };
    const bounded = buildDiagnosticsExport({
      report: huge,
      metrics,
      features: {},
      maxBytes: 64 * 1024,
    });
    expect(new TextEncoder().encode(bounded).length).toBeLessThanOrEqual(64 * 1024);
    expect(JSON.parse(bounded).truncated).toBe(true);
    expect(JSON.parse(bounded).diagnostics.logs).toEqual({ truncated: true });

    const tiny = buildDiagnosticsExport({
      report: huge,
      metrics,
      features: {},
      maxBytes: 500,
    });
    expect(JSON.parse(tiny).diagnostics).toEqual({ truncated: true });
    expect(MAX_DIAGNOSTIC_EXPORT_BYTES).toBe(512 * 1024);
  });
});
