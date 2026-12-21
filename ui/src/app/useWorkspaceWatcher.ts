import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { logError } from "../log";
import { invalidateLspCache, isDiagnosticsSource } from "../lsp";
import { indexWorkspaceSymbols, updateWorkspaceFiles } from "../symbols";

export function useWorkspaceWatcher(
  workspace: string | null,
  symbolIndexEnabled: boolean,
): { symbolIndexing: boolean } {
  const [symbolIndexing, setSymbolIndexing] = useState(false);
  const indexGeneration = useRef(0);

  useEffect(() => {
    if (!symbolIndexEnabled) {
      setSymbolIndexing(false);
      return;
    }
    if (!isTauri() || !workspace) return;
    const generation = ++indexGeneration.current;
    setSymbolIndexing(true);
    void indexWorkspaceSymbols(workspace)
      .catch((error) => logError("index-workspace", error))
      .finally(() => {
        if (indexGeneration.current === generation) setSymbolIndexing(false);
      });
  }, [workspace, symbolIndexEnabled]);

  useEffect(() => {
    if (!isTauri() || !workspace) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let timer: number | undefined;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      if (disposed) return;
      const stop = await listen<string[]>("workspace-changed", (event) => {
        if (disposed) return;
        const paths = Array.isArray(event.payload) ? event.payload : [];
        if (paths.length > 0 && !paths.some(isDiagnosticsSource)) return;
        if (timer) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          timer = undefined;
          void invalidateLspCache();
        }, 300);
      });
      if (disposed) {
        stop();
        return;
      }
      unlisten = stop;
    })();
    return () => {
      disposed = true;
      unlisten?.();
      if (timer) window.clearTimeout(timer);
    };
  }, [workspace]);

  useEffect(() => {
    if (!symbolIndexEnabled || !isTauri() || !workspace) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let bulkTimer: number | undefined;
    let batchTimer: number | undefined;
    const pending = new Set<string>();
    const sourceFile = /\.(rs|mts|cts|ts|tsx|js|jsx|mjs|cjs|py|pyi|go)$/i;

    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      if (disposed) return;
      const stop = await listen<string[]>("workspace-changed", (event) => {
        if (disposed) return;
        const paths = Array.isArray(event.payload) ? event.payload : [];
        const changed = paths.filter((relative) => sourceFile.test(relative));
        if (changed.length === 0) return;
        if (changed.length > 20) {
          if (bulkTimer) window.clearTimeout(bulkTimer);
          bulkTimer = window.setTimeout(() => {
            bulkTimer = undefined;
            const generation = ++indexGeneration.current;
            setSymbolIndexing(true);
            void indexWorkspaceSymbols(workspace)
              .catch((error) => logError("reindex-workspace", error))
              .finally(() => {
                if (indexGeneration.current === generation) {
                  setSymbolIndexing(false);
                }
              });
          }, 1500);
          return;
        }
        for (const relative of changed) pending.add(relative);
        if (batchTimer) window.clearTimeout(batchTimer);
        batchTimer = window.setTimeout(() => {
          batchTimer = undefined;
          const paths = [...pending];
          pending.clear();
          void updateWorkspaceFiles(workspace, paths).catch((error) =>
            logError("update-symbols", error),
          );
        }, 300);
      });
      if (disposed) {
        stop();
        return;
      }
      unlisten = stop;
    })();

    return () => {
      disposed = true;
      unlisten?.();
      if (bulkTimer) window.clearTimeout(bulkTimer);
      if (batchTimer) window.clearTimeout(batchTimer);
    };
  }, [workspace, symbolIndexEnabled]);

  return { symbolIndexing };
}
