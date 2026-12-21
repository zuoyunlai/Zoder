export interface DelegationThreadNode {
  threadId: string;
  backendId: string;
  title: string;
  acpSessionId?: string;
  parentThreadId?: string;
  /** Read-only child threads cannot be edited from the parent view. */
  readOnly?: boolean;
}

export interface DelegationTask {
  taskId: string;
  parentThreadId?: string;
  status: string;
  spec?: string;
  currentDispatchId?: string;
  blockedReason?: string;
  failureReason?: string;
}

export interface DelegationDispatch {
  dispatchId: string;
  taskId: string;
  backendId: string;
  threadId: string;
  attempt: number;
  outcome?: "succeeded" | "failed";
  deliveryState?: string;
  deliveryAttempts?: number;
}

export interface DelegationAsk {
  messageId: string;
  taskId?: string;
  dispatchId?: string;
  threadId?: string;
  body: string;
  answer?: string;
  answeredBy?: string;
}

export interface DelegationWakeMessage {
  messageId: string;
  parentThreadId?: string;
  /** wake | thread_send | thread_interrupt */
  kind?: string;
  body: string;
  deliveryState?: string;
  deliveryAttempts?: number;
  deliveredAt?: string;
}

export interface DelegationGate {
  gateId: string;
  taskId: string;
  question: string;
  options: string[];
  resolution?: string;
  answeredBy?: string;
}

export type GateResolutionResult =
  | { ok: true; gate: DelegationGate }
  | { ok: false; code: "empty" | "invalid_option" | "answer_conflict"; gate: DelegationGate };

/**
 * First gate answer wins. Repeating the same answer is idempotent; a different
 * answer reports `answer_conflict` (FR-014).
 */
export function resolveGateFirstWin(
  gate: DelegationGate,
  answer: string,
  answeredBy: string,
): GateResolutionResult {
  const trimmed = answer.trim();
  if (!trimmed || !answeredBy.trim()) {
    return { ok: false, code: "empty", gate };
  }
  if (gate.resolution !== undefined) {
    if (gate.resolution === trimmed) {
      return { ok: true, gate };
    }
    return { ok: false, code: "answer_conflict", gate };
  }
  if (gate.options.length > 0 && !gate.options.includes(trimmed)) {
    return { ok: false, code: "invalid_option", gate };
  }
  return {
    ok: true,
    gate: { ...gate, resolution: trimmed, answeredBy },
  };
}

/**
 * Cascade stop order for a parent thread: every delegated descendant is
 * cancelled first, deepest children first, and the root thread last.
 */
export function cascadeStopOrder(
  threads: DelegationThreadNode[],
  rootThreadId: string,
): string[] {
  const childrenByParent = new Map<string, DelegationThreadNode[]>();
  for (const thread of threads) {
    if (!thread.parentThreadId) continue;
    const list = childrenByParent.get(thread.parentThreadId) ?? [];
    list.push(thread);
    childrenByParent.set(thread.parentThreadId, list);
  }
  const order: string[] = [];
  const visit = (threadId: string, seen: Set<string>) => {
    if (seen.has(threadId)) return;
    seen.add(threadId);
    for (const child of childrenByParent.get(threadId) ?? []) {
      visit(child.threadId, seen);
    }
    order.push(threadId);
  };
  if (threads.some((thread) => thread.threadId === rootThreadId)) {
    visit(rootThreadId, new Set());
  }
  return order;
}

export interface ThreadLineageRow {
  thread: DelegationThreadNode;
  depth: number;
  task?: DelegationTask;
  dispatch?: DelegationDispatch;
  readOnly: boolean;
}

/** Flattens a thread tree into lineage rows with Task/Dispatch state attached. */
export function buildLineage(
  threads: DelegationThreadNode[],
  tasks: DelegationTask[],
  dispatches: DelegationDispatch[],
  rootThreadId?: string,
): ThreadLineageRow[] {
  const childrenByParent = new Map<string, DelegationThreadNode[]>();
  for (const thread of threads) {
    if (!thread.parentThreadId) continue;
    const list = childrenByParent.get(thread.parentThreadId) ?? [];
    list.push(thread);
    childrenByParent.set(thread.parentThreadId, list);
  }
  const roots = rootThreadId
    ? threads.filter((thread) => thread.threadId === rootThreadId)
    : threads.filter(
        (thread) =>
          !thread.parentThreadId ||
          !threads.some((candidate) => candidate.threadId === thread.parentThreadId),
      );
  const rows: ThreadLineageRow[] = [];
  const seen = new Set<string>();
  const visit = (thread: DelegationThreadNode, depth: number) => {
    if (seen.has(thread.threadId)) return;
    seen.add(thread.threadId);
    const dispatch = dispatches.find((item) => item.threadId === thread.threadId);
    const task = dispatch
      ? tasks.find((item) => item.taskId === dispatch.taskId)
      : tasks.find((item) => item.parentThreadId === thread.threadId);
    rows.push({
      thread,
      depth,
      task,
      dispatch,
      readOnly: thread.readOnly === true || Boolean(thread.parentThreadId),
    });
    for (const child of childrenByParent.get(thread.threadId) ?? []) {
      visit(child, depth + 1);
    }
  };
  for (const root of roots) visit(root, 0);
  return rows;
}

export function askThreadName(ask: DelegationAsk, threads: DelegationThreadNode[]): string {
  if (ask.threadId) {
    return threads.find((thread) => thread.threadId === ask.threadId)?.title ?? ask.threadId;
  }
  if (ask.dispatchId) {
    const dispatchThread = ask.dispatchId;
    return threads.find((thread) => thread.threadId === dispatchThread)?.title ?? ask.dispatchId;
  }
  return "";
}
