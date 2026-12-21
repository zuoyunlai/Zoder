import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { logError } from "../log";
import { listThreads } from "../threads";
import { useAppStore } from "../state/store";
import { DelegationPanel } from "./DelegationPanel";
import type {
  DelegationAsk,
  DelegationDispatch,
  DelegationGate,
  DelegationTask,
  DelegationThreadNode,
} from "../delegation";
import {
  childThreadTitles,
  mapDelegationAsks,
  toDelegationNodes as toNodes,
  type OrchestrationFile,
} from "../delegationRuntime";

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
      const childMap = childThreadTitles(file.threads);
      const mappedAsks: DelegationAsk[] = mapDelegationAsks(
        orchestration.messages,
        orchestration.dispatches,
      );
      setThreads(nodes);
      setTasks(orchestration.tasks);
      setDispatches(orchestration.dispatches);
      setAsks(mappedAsks);
      setGates(orchestration.gates);
      setDelegationState(mappedAsks, orchestration.gates);
      setDelegatedSessions(childMap);
    } catch (error) {
      logError("delegation-dock", error);
    }
  }, [
    rootThreadId,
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
          const targets = threadIds
            .map((threadId) => {
              const thread = threads.find((item) => item.threadId === threadId);
              return thread?.acpSessionId
                ? {
                    sessionId: thread.acpSessionId,
                    backendId: thread.backendId,
                  }
                : null;
            })
            .filter(
              (
                target,
              ): target is { sessionId: string; backendId: string } =>
                Boolean(target),
            );
          void cancelThreadSessions(targets);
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
