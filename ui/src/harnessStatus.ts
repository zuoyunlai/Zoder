export interface HarnessUsage {
  used: number;
  size: number;
}

export interface HarnessTotals {
  cost: number;
  costKnown: boolean;
  estimated: boolean;
  messages: number;
}

export function harnessStatusLine(
  usage: HarnessUsage | null,
  totals: HarnessTotals | null,
): string | null {
  const parts: string[] = [];
  if (usage && usage.size > 0) {
    const percent = Math.min(
      100,
      Math.max(0, Math.round((usage.used / usage.size) * 100)),
    );
    const used = Math.round(usage.used / 1000);
    const size = Math.round(usage.size / 1000);
    parts.push(`context ${percent}% (${used}k/${size}k)`);
  }
  if (totals && totals.costKnown) {
    parts.push(
      `session cost $${totals.cost.toFixed(4)}${totals.estimated ? " (est)" : ""}`,
    );
  }
  if (totals && totals.messages > 0) {
    parts.push(`turns ${totals.messages}`);
  }
  if (parts.length === 0) return null;
  return `[harness] ${parts.join(" · ")}`;
}
