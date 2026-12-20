import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { TerminalBackendView } from "./TerminalBackendView";
import { useAppStore } from "../state/store";
import { useT } from "../i18n";

interface TerminalInfo {
  id: string;
  running: boolean;
  exitCode?: number | null;
  kind: string;
  shell: string;
}

/**
 * Polls managed terminals for a terminal-hosted backend session and renders the
 * raw terminal + cleansed transcript view (Phase 5 T053). Hidden when no such
 * terminal exists or outside Tauri.
 */
export function TerminalBackendPanel() {
  const t = useT();
  const openContinuationPreview = useAppStore((state) => state.openContinuationPreview);
  const [terminal, setTerminal] = useState<TerminalInfo | null>(null);
  const [rawOutput, setRawOutput] = useState("");

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const list = await invoke<TerminalInfo[]>("terminal_list");
        const next = (list ?? []).find((item) => item.kind === "terminal-backend") ?? null;
        if (cancelled) return;
        setTerminal(next);
        if (next) {
          const snapshot = await invoke<string>("terminal_snapshot", { id: next.id });
          if (!cancelled && typeof snapshot === "string") setRawOutput(snapshot);
        }
      } catch {
        // Missing terminal permission or scope is non-fatal for the panel.
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 750);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  if (!terminal) return null;
  return (
    <div className="px-3 py-2">
      <TerminalBackendView
        rawOutput={rawOutput}
        onInput={(text) => {
          void invoke("terminal_input", { id: terminal.id, data: text }).catch(() => {});
        }}
        onContinueInChat={() =>
          openContinuationPreview({
            sourceKind: "terminal",
            sourceId: terminal.id,
            sourceLabel: terminal.shell,
            terminalRaw: rawOutput,
            target: {
              backendId: "bundled",
              name: t("内置 goose"),
              kind: "chat",
              nativeResume: false,
              importable: true,
            },
          })
        }
      />
    </div>
  );
}
