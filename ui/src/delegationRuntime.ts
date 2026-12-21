import type { ZoderThread } from "./threads";
import type {
  DelegationDispatch,
  DelegationGate,
  DelegationTask,
  DelegationThreadNode,
} from "./delegation";

export interface OrchestrationFile {
  tasks: DelegationTask[];
  dispatches: DelegationDispatch[];
  messages: Array<{
    messageId: string;
    dispatchId?: string;
    taskId?: string;
    kind: string;
    body: string;
    answer?: string;
    answeredBy?: string;
    parentThreadId?: string;
    deliveryState?: string;
    deliveryAttempts?: number;
    deliveredAt?: string;
  }>;
  gates: DelegationGate[];
}

export const DELIVERABLE_MESSAGE_KINDS = [
  "wake",
  "thread_send",
  "thread_interrupt",
] as const;

export function deliverableMessages(
  messages: OrchestrationFile["messages"] | undefined,
) {
  return (messages ?? []).filter((message) =>
    (DELIVERABLE_MESSAGE_KINDS as readonly string[]).includes(message.kind),
  );
}

export function toDelegationNodes(
  threads: ZoderThread[],
  rootThreadId?: string,
): DelegationThreadNode[] {
  return threads.map((thread) => ({
    threadId: thread.threadId,
    backendId: thread.backendId,
    title: thread.title,
    acpSessionId: thread.acpSessionId,
    parentThreadId: thread.parentThreadId,
    readOnly: Boolean(thread.parentThreadId) && thread.threadId !== rootThreadId,
  }));
}
