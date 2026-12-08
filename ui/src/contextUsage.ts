export type ContextZone = "ok" | "warning" | "critical" | "unknown";

export const CONTEXT_WARNING_PERCENT = 40;
export const CONTEXT_CRITICAL_PERCENT = 60;

export function contextPercent(
  usage: { used: number; size: number } | null | undefined,
): number | null {
  if (!usage || !Number.isFinite(usage.size) || usage.size <= 0) return null;
  return Math.min(100, Math.round((usage.used / usage.size) * 100));
}

export function contextZone(percent: number | null | undefined): ContextZone {
  if (percent === null || percent === undefined || !Number.isFinite(percent)) {
    return "unknown";
  }
  if (percent >= CONTEXT_CRITICAL_PERCENT) return "critical";
  if (percent >= CONTEXT_WARNING_PERCENT) return "warning";
  return "ok";
}
