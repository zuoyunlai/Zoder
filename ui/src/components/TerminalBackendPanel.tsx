import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { TerminalBackendView } from "./TerminalBackendView";
import { useAppStore } from "../state/store";
import { useT } from "../i18n";
import { listBackends } from "../backendAdmin";
import type { BackendProfile } from "../backendProfiles";
import { BUNDLED_BACKEND_ID } from "../workspace";
import { errorText as errorMessage } from "../errors";
import { logError } from "../log";
import {
  terminalBackendList,
  terminalBackendStartSaved,
  terminalBackendStop,
  type TerminalBackendInfo,
  type TerminalBackendLiveness,
  type TerminalBackendStatus,
} from "../terminalBackend";

type TerminalInfo = TerminalBackendInfo;

/**
 * Polls managed terminals for a terminal-hosted backend session and renders the
 * raw terminal + cleansed transcript view (Phase 5 T053). Hidden when no such
 * terminal exists or outside Tauri.
 */
export function TerminalBackendPanel() {
  const t = useT();
  const openContinuationPreview = useAppStore((state) => state.openContinuationPreview);
  const workspace = useAppStore((state) => state.workspace);
  const [terminal, setTerminal] = useState<TerminalInfo | null>(null);
  const [profiles, setProfiles] = useState<BackendProfile[]>([]);
  const [chatTargets, setChatTargets] = useState<
    Array<{ backendId: string; name: string }>
  >([]);
  const [selectedProfileId, setSelectedProfileId] = useState("");
  const [status, setStatus] = useState<TerminalBackendStatus | null>(null);
  const [rawOutput, setRawOutput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const [list, backendList] = await Promise.all([
        invoke<TerminalInfo[]>("terminal_list"),
        listBackends().catch(() => null),
      ]);
      const terminalProfiles = (backendList?.profiles ?? []).filter(
        (profile) => profile.transport.kind === "terminal",
      );
      setProfiles(terminalProfiles);
      const trustedChatTargets = (backendList?.profiles ?? [])
        .filter(
          (profile) =>
            profile.id !== BUNDLED_BACKEND_ID &&
            profile.transport.kind !== "terminal" &&
            Boolean(profile.trustedHash),
        )
        .map((profile) => ({ backendId: profile.id, name: profile.name }));
      setChatTargets([
        { backendId: BUNDLED_BACKEND_ID, name: t("内置 goose") },
        ...trustedChatTargets,
      ]);
      const terminals = (list ?? []).filter(
        (item) => item.kind === "terminal-backend",
      );
      setSelectedProfileId((current) => {
        if (current && (terminalProfiles.some((p) => p.id === current) ||
          terminals.some((item) => item.profileId === current))) {
          return current;
        }
        return terminals[0]?.profileId ?? terminalProfiles[0]?.id ?? "";
      });
      const next = selectedProfileId
        ? terminals.find((item) => item.profileId === selectedProfileId) ?? null
        : terminals[0] ?? null;
      setTerminal(next);
      if (next) {
        const snapshot = await invoke<string>("terminal_snapshot", { id: next.id });
        setRawOutput((current) =>
          typeof snapshot === "string" ? snapshot : current,
        );
        const nextStatus = await terminalBackendList()
          .then((rows) => rows.find((row) => row.terminalId === next.id) ?? null)
          .catch(() => null);
        setStatus(
          nextStatus ?? {
            terminalId: next.id,
            profileId: next.profileId ?? "",
            running: next.running,
            exitCode: next.exitCode ?? null,
            liveness: next.running
              ? "live"
              : next.exitCode !== null && next.exitCode !== undefined
                ? "exited"
                : "unverifiable",
            tier: "terminal-hosted",
          },
        );
      } else {
        setStatus(null);
        setRawOutput("");
      }
    } catch (cause) {
      logError("terminal-backend-poll", cause);
    }
  }, [selectedProfileId]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 750);
    return () => window.clearInterval(timer);
  }, [refresh]);

  async function start() {
    if (!selectedProfileId) return;
    setBusy(true);
    setError(null);
    try {
      const info = await terminalBackendStartSaved(
        selectedProfileId,
        workspace || terminal?.cwd || "",
      );
      setTerminal(info);
      setRawOutput("");
      await refresh();
    } catch (cause) {
      logError("terminal-backend-start", cause);
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    const profileId = terminal?.profileId ?? selectedProfileId;
    if (!profileId) return;
    setBusy(true);
    setError(null);
    try {
      await terminalBackendStop(profileId);
      setTerminal(null);
      setStatus(null);
      setRawOutput("");
    } catch (cause) {
      logError("terminal-backend-stop", cause);
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  if (!terminal && profiles.length === 0) return null;
  const liveness: TerminalBackendLiveness | null = status?.liveness ??
    (terminal
      ? terminal.running
        ? "live"
        : terminal.exitCode !== null && terminal.exitCode !== undefined
          ? "exited"
          : "unverifiable"
      : null);
  const activeProfile = profiles.find((profile) => profile.id === selectedProfileId);
  const statusText = liveness
    ? liveness === "live"
      ? `${activeProfile?.name ?? terminal?.profileId ?? terminal?.shell ?? ""} · ${t("运行中")}`
      : liveness === "exited"
        ? `${activeProfile?.name ?? terminal?.profileId ?? ""} · ${t(
            "已退出（退出码 {code}）",
            { code: terminal?.exitCode ?? status?.exitCode ?? "" },
          )}`
        : `${activeProfile?.name ?? terminal?.profileId ?? ""} · ${t("存续不明")}`
    : undefined;
  return (
    <div className="px-3 py-2">
      <TerminalBackendView
        rawOutput={rawOutput}
        profiles={profiles.map((profile) => ({
          id: profile.id,
          name: profile.name,
        }))}
        selectedProfileId={selectedProfileId}
        onSelectProfile={setSelectedProfileId}
        onStart={selectedProfileId ? () => void start() : undefined}
        onStop={terminal ? () => void stop() : undefined}
        busy={busy}
        statusText={statusText}
        error={error}
        onInput={(text) => {
          if (!terminal) return;
          void invoke("terminal_input", { id: terminal.id, data: text }).catch(
            (cause) => {
              logError("terminal-backend-input", cause);
              setError(errorMessage(cause));
            },
          );
        }}
        onContinueInChat={
          terminal
            ? () =>
                openContinuationPreview({
                  sourceKind: "terminal",
                  sourceId: terminal.id,
                  sourceLabel:
                    activeProfile?.name ?? terminal.shell ?? t("终端托管"),
                  terminalRaw: rawOutput,
                  target: {
                    backendId: BUNDLED_BACKEND_ID,
                    name: t("内置 goose"),
                    kind: "chat",
                    nativeResume: false,
                    importable: true,
                  },
                  targets: (chatTargets.length > 0
                    ? chatTargets
                    : [{ backendId: BUNDLED_BACKEND_ID, name: t("内置 goose") }]
                  ).map((target) => ({
                    backendId: target.backendId,
                    name: target.name,
                    kind: "chat" as const,
                    nativeResume: false,
                    importable: true,
                  })),
                })
            : undefined
        }
      />
    </div>
  );
}
