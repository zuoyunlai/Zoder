export interface WireUsage {
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  cost?: number | null;
  costSource?: "provider_reported" | "estimated" | null;
  elapsedMs?: number | null;
  timeToFirstTokenMs?: number | null;
  isCompaction?: boolean;
}

export interface UsageTotals {
  input: number;
  output: number;
  total: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  costKnown: boolean;
  estimated: boolean;
  elapsedMs: number;
  messages: number;
  compactions: number;
}

export interface SessionUsage {
  session: UsageTotals;
  turn: UsageTotals;
}

export function emptyUsageTotals(): UsageTotals {
  return {
    input: 0,
    output: 0,
    total: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    costKnown: true,
    estimated: false,
    elapsedMs: 0,
    messages: 0,
    compactions: 0,
  };
}

export function addMessageUsage(
  totals: UsageTotals,
  usage: WireUsage,
): UsageTotals {
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  return {
    input: totals.input + input,
    output: totals.output + output,
    total: totals.total + (usage.totalTokens ?? input + output),
    cacheRead: totals.cacheRead + (usage.cacheReadTokens ?? 0),
    cacheWrite: totals.cacheWrite + (usage.cacheWriteTokens ?? 0),
    cost: totals.cost + (usage.cost ?? 0),
    costKnown: totals.costKnown && usage.cost != null,
    estimated: totals.estimated || usage.costSource === "estimated",
    elapsedMs: totals.elapsedMs + (usage.elapsedMs ?? 0),
    messages: totals.messages + 1,
    compactions: totals.compactions + (usage.isCompaction ? 1 : 0),
  };
}

export function addSessionUsage(
  current: SessionUsage | undefined,
  usage: WireUsage,
): SessionUsage {
  const base = current ?? {
    session: emptyUsageTotals(),
    turn: emptyUsageTotals(),
  };
  return {
    session: addMessageUsage(base.session, usage),
    turn: addMessageUsage(base.turn, usage),
  };
}

export function resetTurn(
  current: SessionUsage | undefined,
): SessionUsage | undefined {
  if (!current) return current;
  return { session: current.session, turn: emptyUsageTotals() };
}

export function formatCost(cost: number): string {
  if (cost === 0) return "$0.00";
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(2)}`;
}

export interface BackendUsage {
  /** False until the backend reported at least one message_usage update. */
  hasData: boolean;
  totals: UsageTotals;
}

export const EMPTY_BACKEND_USAGE: BackendUsage = {
  hasData: false,
  totals: emptyUsageTotals(),
};

/** Aggregates one backend's reported usage; absence stays `hasData: false`. */
export function mergeBackendUsage(
  current: BackendUsage | undefined,
  usage: WireUsage,
): BackendUsage {
  const base = current ?? EMPTY_BACKEND_USAGE;
  return {
    hasData: true,
    totals: addMessageUsage(base.totals, usage),
  };
}
