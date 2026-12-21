import { useEffect } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { logError } from "../log";
import { listThreads } from "../threads";
import { useAppStore } from "../state/store";
import {
  childThreadTitles,
  deliverableMessages,
  mapDelegationAsks,
  toDelegationNodes,
  type OrchestrationFile,
} from "../delegationRuntime";

/**
 * Delivers persisted orchestration wakes and dispatch work while Zoder MCP is
 * enabled, independent of whether a thread is currently open or the lineage
 * dock is mounted. Renders nothing.
 */
export function DelegationDispatcher() {
  const deliverDelegationWakes = useAppStore(
    (state) => state.deliverDelegationWakes,
  );
  const deliverDelegationDispatches = useAppStore(
    (state) => state.deliverDelegationDispatches,
  );
  const setDelegationState = useAppStore((state) => state.setDelegationState);
  const setDelegatedSessions = useAppStore(
    (state) => state.setDelegatedSessions,
  );

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let loading = false;
    const load = async () => {
      if (loading || disposed) return;
      loading = true;
      try {
        const [file, orchestration] = await Promise.all([
          listThreads(),
          invoke<OrchestrationFile>("orchestration_list"),
        ]);
        if (disposed) return;
        const nodes = toDelegationNodes(file.threads);
        setDelegatedSessions(childThreadTitles(file.threads));
        setDelegationState(
          mapDelegationAsks(orchestration.messages, orchestration.dispatches),
          orchestration.gates ?? [],
        );
        void deliverDelegationWakes(
          deliverableMessages(orchestration.messages),
          nodes,
        ).catch((error) => logError("delegation-wakes", error));
        void deliverDelegationDispatches(
          orchestration.tasks ?? [],
          orchestration.dispatches ?? [],
          file.threads,
        ).catch((error) => logError("delegation-dispatches", error));
      } catch (error) {
        logError("delegation-dispatcher", error);
      } finally {
        loading = false;
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 3000);
    let unlisten: (() => void) | undefined;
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
    return () => {
      disposed = true;
      unlisten?.();
      window.clearInterval(timer);
    };
  }, [
    deliverDelegationWakes,
    deliverDelegationDispatches,
    setDelegationState,
    setDelegatedSessions,
  ]);

  return null;
}
