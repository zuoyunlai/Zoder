import type { ZoderThread } from "./threads";
import type {
  DelegationAsk,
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

export function childThreadTitles(threads: ZoderThread[]): Record<string, string> {
  const childMap: Record<string, string> = {};
  for (const thread of threads) {
    if (thread.parentThreadId && thread.acpSessionId) {
      childMap[`${thread.backendId}:${thread.acpSessionId}`] = thread.title;
    }
  }
  return childMap;
}

export function mapDelegationAsks(
  messages: OrchestrationFile["messages"] | undefined,
  dispatches: OrchestrationFile["dispatches"] | undefined,
): DelegationAsk[] {
  return (messages ?? [])
    .filter((message) => message.kind === "ask" && !message.answer)
    .map((message) => {
      const dispatch = (dispatches ?? []).find(
        (item) => item.dispatchId === message.dispatchId,
      );
      return {
        messageId: message.messageId,
        taskId: message.taskId,
        dispatchId: message.dispatchId,
        threadId: dispatch?.threadId,
        body: message.body,
        answer: message.answer,
        answeredBy: message.answeredBy,
      };
    });
}
