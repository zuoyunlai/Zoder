import { createVersionedStorage } from "./settings/schema";

/** Local-only usage metrics (differentiation-visibility FR-008 / NFR-004). */
export interface LocalMetrics {
  installedAt: number;
  firstTaskMs: number | null;
  turnsCompleted: number;
  turnsFailed: number;
  sessionsCreated: number;
  backends: Record<string, number>;
  approvalsAllowed: number;
  approvalsDenied: number;
  totalTokens: number;
  costUsd: number;
  costKnown: boolean;
  collaborationTasks: number;
}

const STORAGE_KEY = "zoder.metrics";
const MAX_BACKENDS = 32;
const MAX_ID_LEN = 64;

function emptyMetrics(now = Date.now()): LocalMetrics {
  return {
    installedAt: now,
    firstTaskMs: null,
    turnsCompleted: 0,
    turnsFailed: 0,
    sessionsCreated: 0,
    backends: {},
    approvalsAllowed: 0,
    approvalsDenied: 0,
    totalTokens: 0,
    costUsd: 0,
    costKnown: true,
    collaborationTasks: 0,
  };
}

function nonNegative(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : fallback;
}

export function parseMetrics(value: unknown): LocalMetrics | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  const base = emptyMetrics(nonNegative(raw.installedAt, Date.now()));
  const backends: Record<string, number> = {};
  if (
    raw.backends &&
    typeof raw.backends === "object" &&
    !Array.isArray(raw.backends)
  ) {
    for (const [key, count] of Object.entries(
      raw.backends as Record<string, unknown>,
    ).slice(0, MAX_BACKENDS)) {
      if (!key || key.length > MAX_ID_LEN) continue;
      if (typeof count !== "number" || !Number.isFinite(count)) continue;
      const bounded = Math.min(nonNegative(count), 1e12);
      if (bounded > 0) backends[key] = bounded;
    }
  }
  const firstTaskMs = raw.firstTaskMs;
  return {
    installedAt: base.installedAt,
    firstTaskMs:
      typeof firstTaskMs === "number" &&
      Number.isFinite(firstTaskMs) &&
      firstTaskMs >= 0
        ? Math.min(firstTaskMs, 1e15)
        : null,
    turnsCompleted: Math.min(nonNegative(raw.turnsCompleted), 1e12),
    turnsFailed: Math.min(nonNegative(raw.turnsFailed), 1e12),
    sessionsCreated: Math.min(nonNegative(raw.sessionsCreated), 1e12),
    backends,
    approvalsAllowed: Math.min(nonNegative(raw.approvalsAllowed), 1e12),
    approvalsDenied: Math.min(nonNegative(raw.approvalsDenied), 1e12),
    totalTokens: Math.min(nonNegative(raw.totalTokens), 1e15),
    costUsd: Math.min(nonNegative(raw.costUsd), 1e12),
    costKnown: raw.costKnown !== false,
    collaborationTasks: Math.min(nonNegative(raw.collaborationTasks), 1e12),
  };
}

const storage = createVersionedStorage<LocalMetrics>({
  key: STORAGE_KEY,
  version: 1,
  empty: () => emptyMetrics(),
  parse: parseMetrics,
});

let current: LocalMetrics | null = null;
const listeners = new Set<() => void>();

function ensure(): LocalMetrics {
  if (!current) {
    try {
      current = storage.load();
    } catch {
      current = emptyMetrics();
    }
  }
  return current;
}

function commit(next: LocalMetrics): void {
  current = next;
  try {
    storage.save(next);
  } catch {
    // Storage may be unavailable; the in-memory snapshot still applies.
  }
  for (const listener of listeners) listener();
}

function mutate(update: (metrics: LocalMetrics) => LocalMetrics): void {
  const base = ensure();
  commit(update({ ...base, backends: { ...base.backends } }));
}

export function getLocalMetrics(): LocalMetrics {
  return ensure();
}

export function subscribeLocalMetrics(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function recordTurnCompleted(input: {
  backendId: string;
  totalTokens: number;
  costUsd: number;
  costKnown: boolean;
  now?: number;
}): void {
  mutate((metrics) => {
    const now = input.now ?? Date.now();
    const backendId = input.backendId.slice(0, MAX_ID_LEN) || "bundled";
    const backends = { ...metrics.backends };
    if (backendId in backends || Object.keys(backends).length < MAX_BACKENDS) {
      backends[backendId] = (backends[backendId] ?? 0) + 1;
    }
    return {
      ...metrics,
      firstTaskMs:
        metrics.firstTaskMs === null
          ? Math.max(0, now - metrics.installedAt)
          : metrics.firstTaskMs,
      turnsCompleted: metrics.turnsCompleted + 1,
      backends,
      totalTokens: metrics.totalTokens + nonNegative(input.totalTokens),
      costUsd: metrics.costUsd + nonNegative(input.costUsd),
      costKnown: metrics.costKnown && input.costKnown,
    };
  });
}

export function recordTurnFailed(): void {
  mutate((metrics) => ({
    ...metrics,
    turnsFailed: metrics.turnsFailed + 1,
  }));
}

export function recordSessionCreated(): void {
  mutate((metrics) => ({
    ...metrics,
    sessionsCreated: metrics.sessionsCreated + 1,
  }));
}

export function recordApproval(allowed: boolean): void {
  mutate((metrics) =>
    allowed
      ? { ...metrics, approvalsAllowed: metrics.approvalsAllowed + 1 }
      : { ...metrics, approvalsDenied: metrics.approvalsDenied + 1 },
  );
}

export function recordCollaborationTasks(count: number): void {
  const bounded = Math.min(Math.floor(nonNegative(count)), 1e6);
  if (bounded <= 0) return;
  mutate((metrics) => ({
    ...metrics,
    collaborationTasks: metrics.collaborationTasks + bounded,
  }));
}

export function clearLocalMetrics(): LocalMetrics {
  const next = emptyMetrics();
  commit(next);
  return next;
}

/** Test helper: drop the in-memory cache so the next read uses localStorage. */
export function resetMetricsForTests(): void {
  current = null;
  listeners.clear();
}
