export type LedgerTaskStatus =
  | "pending"
  | "in_progress"
  | "done"
  | "blocked";

export type LedgerReview = "pending" | "clean" | "issues";

export interface LedgerTask {
  id: string;
  title: string;
  status: LedgerTaskStatus;
  base?: string;
  head?: string;
  review?: LedgerReview;
  brief?: string;
  notes?: string;
}

export interface Ledger {
  version: 1;
  plan?: string;
  updatedAt?: string;
  tasks: LedgerTask[];
}

export interface LedgerTotals {
  total: number;
  done: number;
  inProgress: number;
  blocked: number;
  pending: number;
}

const STATUSES = new Set<LedgerTaskStatus>([
  "pending",
  "in_progress",
  "done",
  "blocked",
]);
const REVIEWS = new Set<LedgerReview>(["pending", "clean", "issues"]);

function readString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function parseLedger(text: string): Ledger | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.version !== 1 || !Array.isArray(record.tasks)) return null;

  const tasks: LedgerTask[] = [];
  for (const item of record.tasks) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const task = item as Record<string, unknown>;
    const id = readString(task.id);
    const title = readString(task.title);
    const status = readString(task.status);
    if (
      !id ||
      !title ||
      !status ||
      !STATUSES.has(status as LedgerTaskStatus)
    ) {
      return null;
    }
    const review = readString(task.review);
    if (review && !REVIEWS.has(review as LedgerReview)) return null;
    tasks.push({
      id,
      title,
      status: status as LedgerTaskStatus,
      base: readString(task.base) ?? undefined,
      head: readString(task.head) ?? undefined,
      review: (review as LedgerReview | null) ?? undefined,
      brief: readString(task.brief) ?? undefined,
      notes: readString(task.notes) ?? undefined,
    });
  }

  return {
    version: 1,
    plan: readString(record.plan) ?? undefined,
    updatedAt: readString(record.updatedAt) ?? undefined,
    tasks,
  };
}

export function ledgerTotals(tasks: LedgerTask[]): LedgerTotals {
  const totals: LedgerTotals = {
    total: tasks.length,
    done: 0,
    inProgress: 0,
    blocked: 0,
    pending: 0,
  };
  for (const task of tasks) {
    if (task.status === "done") totals.done += 1;
    else if (task.status === "in_progress") totals.inProgress += 1;
    else if (task.status === "blocked") totals.blocked += 1;
    else totals.pending += 1;
  }
  return totals;
}
