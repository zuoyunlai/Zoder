import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { logError } from "../log";
import { listThreads, type ZoderThread } from "../threads";
import { useAppStore } from "../state/store";
import { DelegationPanel } from "./DelegationPanel";
import type {
  DelegationAsk,
  DelegationDispatch,
  DelegationGate,
  DelegationTask,
  DelegationThreadNode,
} from "../delegation";

interface OrchestrationFile {
  tasks: Array<{
    taskId: string;
    parentThreadId?: string;
    status: string;
    spec?: string;
    currentDispatchId?: string;
    blockedReason?: string;
    failureReason?: string;
  }>;
  dispatches: Array<{
    dispatchId: string;
    taskId: string;
    backendId: string;
    threadId: string;
    attempt: number;
    outcome?: "succeeded" | "failed";
    deliveryState?: string;
    deliveryAttempts?: number;
  }>;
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
  gates: Array<DelegationGate>;
}

function toNodes(threads: ZoderThread[], rootThreadId?: string): DelegationThreadNode[] {
  return threads.map((thread) => ({
    threadId: thread.threadId,
    backendId: thread.backendId,
    title: thread.title,
    acpSessionId: thread.acpSessionId,
    parentThreadId: thread.parentThreadId,
    readOnly: Boolean(thread.parentThreadId) && thread.threadId !== rootThreadId,
  }));
}

/**
 * Loads persisted delegated threads and orchestration state for the active
 * thread and renders the lineage / ask / gate panel (P3 T043). Hidden when no
 * delegated threads exist or outside Tauri.
 */
export function DelegationDock({ rootThreadId }: { rootThreadId: string }) {
  const setDelegationState = useAppStore((state) => state.setDelegationState);
  const setDelegatedSessions = useAppStore((state) => state.setDelegatedSessions);
  const cancelThreadSessions = useAppStore((state) => state.cancelThreadSessions);
  const answerDelegationGate = useAppStore((state) => state.answerDelegationGate);
  const answerDelegationAsk = useAppStore((state) => state.answerDelegationAsk);
  const deliverDelegationWakes = useAppStore((state) => state.deliverDelegationWakes);
  const deliverDelegationDispatches = useAppStore(
    (state) => state.deliverDelegationDispatches,
  );
  const [threads, setThreads] = useState<DelegationThreadNode[]>([]);
  const [tasks, setTasks] = useState<DelegationTask[]>([]);
  const [dispatches, setDispatches] = useState<DelegationDispatch[]>([]);
  const [asks, setAsks] = useState<DelegationAsk[]>([]);
  const [gates, setGates] = useState<DelegationGate[]>([]);

  const load = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const [file, orchestration] = await Promise.all([
        listThreads(),
        invoke<OrchestrationFile>("orchestration_list"),
      ]);
      const nodes = toNodes(file.threads, rootThreadId);
      const childMap: Record<string, string> = {};
      for (const thread of file.threads) {
        if (thread.parentThreadId && thread.acpSessionId) {
          childMap[thread.acpSessionId] = thread.title;
        }
      }
      const mappedAsks: DelegationAsk[] = orchestration.messages
        .filter((message) => message.kind === "ask" && !message.answer)
        .map((message) => {
          const dispatch = orchestration.dispatches.find(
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
      setThreads(nodes);
      setTasks(orchestration.tasks);
      setDispatches(orchestration.dispatches);
      setAsks(mappedAsks);
      setGates(orchestration.gates);
      setDelegationState(mappedAsks, orchestration.gates);
      setDelegatedSessions(childMap);
      void deliverDelegationWakes(
        (orchestration.messages ?? []).filter((message) =>
          ["wake", "thread_send", "thread_interrupt"].includes(message.kind),
        ),
        nodes,
      ).catch((error) => logError("delegation-wakes", error));
      void deliverDelegationDispatches(
        orchestration.tasks ?? [],
        orchestration.dispatches ?? [],
        file.threads,
      ).catch((error) => logError("delegation-dispatches", error));
    } catch (error) {
      logError("delegation-dock", error);
    }
  }, [
    rootThreadId,
    deliverDelegationWakes,
    deliverDelegationDispatches,
    setDelegatedSessions,
    setDelegationState,
  ]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 3000);
    let disposed = false;
    let unlisten: (() => void) | undefined;
    if (isTauri()) {
      void import("@tauri-apps/api/event")
        .then(({ listen }) =>
          listen("orchestration://changed", () => {
            void load();
          }),
        )
        .then((stop) => {
          if (typeof stop !== "function") return;
          if (disposed) stop();
          else unlisten = stop;
        })
        .catch(() => {
          // Polling above remains the fallback when events are unavailable.
        });
    }
    return () => {
      disposed = true;
      unlisten?.();
      window.clearInterval(timer);
    };
  }, [load]);

  if (!threads.some((thread) => thread.parentThreadId)) return null;
  const effectiveRoot = threads.some((thread) => thread.threadId === rootThreadId)
    ? rootThreadId
    : threads.find((thread) => thread.parentThreadId)?.parentThreadId ?? rootThreadId;
  return (
    <div className="px-3 py-2">
      <DelegationPanel
        rootThreadId={effectiveRoot}
        threads={threads}
        tasks={tasks}
        dispatches={dispatches}
        asks={asks}
        gates={gates}
        onStopCascade={(threadIds) => {
          const sessionIds = threadIds
            .map(
              (threadId) =>
                threads.find((thread) => thread.threadId === threadId)?.acpSessionId,
            )
            .filter((sessionId): sessionId is string => Boolean(sessionId));
          void cancelThreadSessions(sessionIds);
        }}
        onAnswerGate={(gate) => {
          if (gate.resolution !== undefined) {
            void answerDelegationGate(gate.gateId, gate.resolution);
          }
        }}
        onAnswerAsk={(ask, answer) => {
          void answerDelegationAsk(ask.messageId, answer);
        }}
      />
    </div>
  );
}
