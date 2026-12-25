import type { LocalMetrics } from "./metrics";
import { redactText } from "./redaction";

export const MAX_DIAGNOSTIC_EXPORT_BYTES = 512 * 1024;

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Builds the user-triggered diagnostic package (differentiation-visibility
 * FR-008 / R2-4). It contains version, feature flags, local metrics and the
 * already-summarized diagnostics report, always passed through the existing
 * redaction rules and bounded to `maxBytes`.
 */
export function buildDiagnosticsExport(input: {
  report: unknown;
  metrics: LocalMetrics;
  features: Record<string, boolean>;
  contract?: unknown;
  now?: Date;
  maxBytes?: number;
}): string {
  const maxBytes = input.maxBytes ?? MAX_DIAGNOSTIC_EXPORT_BYTES;
  const base = {
    version: 1,
    exportedAt: (input.now ?? new Date()).toISOString(),
    metrics: input.metrics,
    features: input.features,
    contract: input.contract ?? null,
    diagnostics: input.report,
  };
  let text = redactText(JSON.stringify(base, null, 2));
  if (byteLength(text) <= maxBytes) return text;

  // Drop log bodies first, keeping the system/errors summary.
  const diagnostics =
    input.report && typeof input.report === "object" && !Array.isArray(input.report)
      ? { ...(input.report as Record<string, unknown>), logs: { truncated: true } }
      : { truncated: true };
  text = redactText(
    JSON.stringify(
      { ...base, diagnostics, truncated: true, truncatedAt: "diagnostics.logs" },
      null,
      2,
    ),
  );
  if (byteLength(text) <= maxBytes) return text;

  // Last resort: drop the diagnostics body entirely. Metrics and flags are tiny.
  return redactText(
    JSON.stringify(
      {
        ...base,
        diagnostics: { truncated: true },
        truncated: true,
        truncatedAt: "diagnostics",
      },
      null,
      2,
    ),
  );
}
