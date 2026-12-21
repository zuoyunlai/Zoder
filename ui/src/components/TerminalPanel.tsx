import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { Plus, X } from "lucide-react";
import { useT } from "../i18n";
import { useAppStore } from "../state/store";
import { DEFAULT_SHORTCUT_COMMANDS } from "../shortcuts/defaults";
import { effectiveBindings } from "../shortcuts/conflicts";
import { ariaBinding, labeledBindingHint } from "../shortcuts/format";
import { useShortcutBindings } from "../shortcuts/store";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";
import { listBackends } from "../backendAdmin";
import { localizeBackendMessage } from "../backendMessages";

export interface TerminalInfo {
  id: string;
  running: boolean;
  exitCode: number | null;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
  /** T012: "local" | "ssh". Absent on older payloads, which are always local. */
  kind?: string;
  /** T012: the backend profile an SSH terminal belongs to; null for local. */
  profileId?: string | null;
}

type Xterm = import("@xterm/xterm").Terminal;

const INPUT_CHUNK_CHARS = 8 * 1024;
const MAX_TABS = 8;
let tabCounter = 0;

/**
 * Registry rows for the `terminal` scope. `run` is bound in the panel, while bindings,
 * scope and `allowInTerminal` come from the registry so rebinding keeps working.
 */
const TERMINAL_NEW_TAB = DEFAULT_SHORTCUT_COMMANDS.find(
  (command) => command.id === "terminal.new-tab",
);
const TERMINAL_CLOSE_TAB = DEFAULT_SHORTCUT_COMMANDS.find(
  (command) => command.id === "terminal.close-tab",
);

interface RuntimeState {
  running: boolean;
  exitCode: number | null;
  kind: string;
  profileId: string | null;
}

function runtimeFromInfo(info: TerminalInfo): RuntimeState {
  return {
    running: info.running,
    exitCode: info.exitCode ?? null,
    kind: info.kind ?? "local",
    profileId: info.profileId ?? null,
  };
}

export function TerminalPanel({ workspace }: { workspace: string }) {
  const t = useT();
  const tabs = useAppStore((state) => state.terminalTabs);
  const activeId = useAppStore((state) => state.activeTerminalId);
  const addTerminalTab = useAppStore((state) => state.addTerminalTab);
  const removeTerminalTab = useAppStore((state) => state.removeTerminalTab);
  const setActiveTerminalId = useAppStore((state) => state.setActiveTerminalId);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Xterm | null>(null);
  const fitRef = useRef<{ fit: () => void } | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const replayTokenRef = useRef(0);
  const pendingSnapshotIdRef = useRef<string | null>(null);
  const pendingOutputRef = useRef<string[]>([]);
  const tabButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const [runtime, setRuntime] = useState<Record<string, RuntimeState>>({});
  const [ready, setReady] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const desktop = isTauri();
  const shortcutBindings = useShortcutBindings();
  // Same registry rows the scope below contributes, so a rebind moves the tooltip too.
  const newTabBindings = TERMINAL_NEW_TAB
    ? effectiveBindings(TERMINAL_NEW_TAB, shortcutBindings)
    : [];
  const closeTabBindings = TERMINAL_CLOSE_TAB
    ? effectiveBindings(TERMINAL_CLOSE_TAB, shortcutBindings)
    : [];

  const activeTab = tabs.find((tab) => tab.id === activeId) ?? null;
  const activeRuntime = activeId ? runtime[activeId] : undefined;
  const activeIsSsh = activeRuntime?.kind === "ssh";

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function remoteProfileName(profileId: string): Promise<string> {
    try {
      const list = await listBackends();
      const name = list.profiles.find((profile) => profile.id === profileId)?.name;
      return name && name.trim() !== "" ? name : profileId;
    } catch {
      return profileId;
    }
  }

  async function createTab(targetWorkspace: string) {
    if (!targetWorkspace) {
      setError(t("未选择工作区"));
      return;
    }
    if (useAppStore.getState().terminalTabs.length >= MAX_TABS) {
      setError(t("最多 {count} 个终端").replace("{count}", String(MAX_TABS)));
      return;
    }
    const state = useAppStore.getState();
    if (state.workspaceScope === "remote") {
      const profileId = state.remoteProfileId;
      if (!profileId) {
        setError(t("请先连接远程工作区"));
        return;
      }
      setStarting(true);
      setError(null);
      try {
        const started = await invoke<TerminalInfo>("terminal_start_ssh", {
          profileId,
          workspace: targetWorkspace,
        });
        if (!mountedRef.current) {
          void invoke("terminal_stop", { id: started.id }).catch(() => {});
          return;
        }
        const title = await remoteProfileName(profileId);
        if (!mountedRef.current) {
          void invoke("terminal_stop", { id: started.id }).catch(() => {});
          return;
        }
        addTerminalTab({
          id: started.id,
          title,
          workspace: targetWorkspace,
        });
        setRuntime((previous) => ({
          ...previous,
          [started.id]: runtimeFromInfo(started),
        }));
      } catch (failure) {
        if (mountedRef.current) setError(String(failure));
      } finally {
        if (mountedRef.current) setStarting(false);
      }
      return;
    }
    setStarting(true);
    setError(null);
    try {
      const started = await invoke<TerminalInfo>("terminal_start", {
        workspace: targetWorkspace,
      });
      if (!mountedRef.current) {
        void invoke("terminal_stop", { id: started.id }).catch(() => {});
        return;
      }
      tabCounter += 1;
      addTerminalTab({
        id: started.id,
        title: `PowerShell ${tabCounter}`,
        workspace: targetWorkspace,
      });
      setRuntime((previous) => ({
        ...previous,
        [started.id]: runtimeFromInfo(started),
      }));
    } catch (failure) {
      if (mountedRef.current) setError(String(failure));
    } finally {
      if (mountedRef.current) setStarting(false);
    }
  }

  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let unlistenOutput: UnlistenFn | null = null;
    let unlistenExit: UnlistenFn | null = null;
    let observer: ResizeObserver | null = null;
    let dataDisposable: { dispose: () => void } | null = null;

    async function mount() {
      try {
        const [{ Terminal }, { FitAddon }] = await Promise.all([
          import("@xterm/xterm"),
          import("@xterm/addon-fit"),
        ]);
        await import("@xterm/xterm/css/xterm.css");
        if (disposed || !hostRef.current) return;
        const styles = getComputedStyle(document.body);
        const term = new Terminal({
          convertEol: false,
          cursorBlink: true,
          scrollback: 5000,
          fontFamily: '"Cascadia Mono", Consolas, monospace',
          fontSize: 12,
          theme: {
            background: styles.backgroundColor,
            foreground: styles.color,
            cursor: styles.color,
          },
        });
        const fit = new FitAddon();
        term.loadAddon(fit);
        term.open(hostRef.current);
        term.focus();
        termRef.current = term;
        fitRef.current = fit;

        dataDisposable = term.onData((data) => {
          const id = activeIdRef.current;
          if (!id) return;
          void (async () => {
            try {
              for (
                let offset = 0;
                offset < data.length;
                offset += INPUT_CHUNK_CHARS
              ) {
                await invoke("terminal_input", {
                  id,
                  data: data.slice(offset, offset + INPUT_CHUNK_CHARS),
                });
              }
            } catch (failure) {
              setError(String(failure));
            }
          })();
        });
        const stopOutput = await listen<{ id: string; data: string }>(
          "terminal://output",
          (event) => {
            if (disposed) return;
            if (event.payload.id !== activeIdRef.current) return;
            if (pendingSnapshotIdRef.current === event.payload.id) {
              pendingOutputRef.current.push(event.payload.data);
              return;
            }
            term.write(event.payload.data);
          },
        );
        if (disposed) {
          stopOutput();
          return;
        }
        unlistenOutput = stopOutput;
        const stopExit = await listen<{ id: string; code: number }>(
          "terminal://exit",
          (event) => {
            if (disposed) return;
            setRuntime((previous) => ({
              ...previous,
              [event.payload.id]: {
                running: false,
                exitCode: event.payload.code,
                kind: previous[event.payload.id]?.kind ?? "local",
                profileId: previous[event.payload.id]?.profileId ?? null,
              },
            }));
          },
        );
        if (disposed) {
          stopExit();
          return;
        }
        unlistenExit = stopExit;
        if (typeof ResizeObserver !== "undefined") {
          observer = new ResizeObserver(() => {
            fit.fit();
            const id = activeIdRef.current;
            if (id) {
              void invoke("terminal_resize", {
                id,
                cols: term.cols,
                rows: term.rows,
              }).catch(() => {
                // A failed resize should not break the observer.
              });
            }
          });
          observer.observe(hostRef.current);
        }
        if (!disposed) setReady(true);
      } catch (failure) {
        if (!disposed) setError(String(failure));
      }
    }

    void mount();
    return () => {
      disposed = true;
      observer?.disconnect();
      unlistenOutput?.();
      unlistenExit?.();
      dataDisposable?.dispose();
      termRef.current?.dispose();
      termRef.current = null;
      fitRef.current = null;
      activeIdRef.current = null;
      setReady(false);
    };
  }, [desktop]);

  useEffect(() => {
    if (!ready || !desktop) return;
    let cancelled = false;
    void (async () => {
      try {
        const infos = await invoke<TerminalInfo[]>("terminal_list");
        if (cancelled) return;
        const known = new Map(infos.map((info) => [info.id, info]));
        setRuntime(
          Object.fromEntries(
            infos.map((info) => [info.id, runtimeFromInfo(info)]),
          ),
        );
        const state = useAppStore.getState();
        for (const tab of state.terminalTabs) {
          if (!known.has(tab.id)) state.removeTerminalTab(tab.id);
        }
        const remaining = useAppStore.getState().terminalTabs;
        if (remaining.length === 0) {
          await createTab(workspaceRef.current);
        } else if (
          !remaining.some((tab) => tab.id === state.activeTerminalId)
        ) {
          state.setActiveTerminalId(remaining[0].id);
        }
      } catch (failure) {
        if (!cancelled) setError(String(failure));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, desktop]);

  // An SSH terminal can be started outside this panel (terminal_start_ssh), so
  // the tab bar re-reads `kind`/`profileId` whenever the tab set changes. This
  // only refreshes the badge metadata: it never adds, removes or stops a tab.
  const tabIdKey = tabs.map((tab) => tab.id).join("\n");
  useEffect(() => {
    if (!ready || !desktop) return;
    let cancelled = false;
    void (async () => {
      try {
        const infos = await invoke<TerminalInfo[]>("terminal_list");
        if (cancelled) return;
        setRuntime((previous) => {
          let changed = false;
          const next = { ...previous };
          for (const item of infos) {
            const current = next[item.id];
            const kind = item.kind ?? "local";
            const profileId = item.profileId ?? null;
            if (
              current &&
              current.kind === kind &&
              current.profileId === profileId
            ) {
              continue;
            }
            next[item.id] = current
              ? { ...current, kind, profileId }
              : {
                  running: item.running,
                  exitCode: item.exitCode ?? null,
                  kind,
                  profileId,
                };
            changed = true;
          }
          return changed ? next : previous;
        });
      } catch {
        // A failed refresh keeps the last known badges.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, desktop, tabIdKey]);

  async function replaySnapshot(id: string, term: Xterm): Promise<boolean> {
    const token = ++replayTokenRef.current;
    pendingSnapshotIdRef.current = id;
    pendingOutputRef.current = [];
    let applied = false;
    try {
      const snapshot = await invoke<string>("terminal_snapshot", { id });
      if (
        replayTokenRef.current === token &&
        activeIdRef.current === id &&
        termRef.current === term
      ) {
        term.write(snapshot);
        applied = true;
      }
    } catch {
      applied =
        replayTokenRef.current === token &&
        activeIdRef.current === id &&
        termRef.current === term;
    }
    if (replayTokenRef.current === token) {
      pendingSnapshotIdRef.current = null;
      const buffered = pendingOutputRef.current;
      pendingOutputRef.current = [];
      if (
        buffered.length > 0 &&
        activeIdRef.current === id &&
        termRef.current === term
      ) {
        term.write(buffered.join(""));
      }
    }
    return applied;
  }

  useEffect(() => {
    activeIdRef.current = activeId;
    if (!ready || !activeId) return;
    const term = termRef.current;
    if (!term) return;
    let cancelled = false;
    term.reset();
    void replaySnapshot(activeId, term).then((applied) => {
      if (cancelled) return;
      fitRef.current?.fit();
      term.focus();
      if (!applied) return;
      void invoke("terminal_resize", {
        id: activeId,
        cols: term.cols,
        rows: term.rows,
      }).catch(() => {
        // A failed resize keeps the previous size.
      });
    });
    return () => {
      cancelled = true;
    };
  }, [ready, activeId]);

  // Ctrl+Shift+T/W belong to the dispatcher (FR-011, FR-013): this panel owns the
  // `terminal` scope while mounted. The spread rows carry `allowInTerminal`, so no
  // other scope can intercept a key while the terminal has focus.
  useShortcutScope("terminal", {
    commands: desktop
      ? [
          ...(TERMINAL_NEW_TAB === undefined
            ? []
            : [
                {
                  ...TERMINAL_NEW_TAB,
                  run: () => {
                    void createTab(workspaceRef.current);
                  },
                },
              ]),
          ...(TERMINAL_CLOSE_TAB === undefined
            ? []
            : [
                {
                  ...TERMINAL_CLOSE_TAB,
                  run: () => {
                    if (activeId !== null) void closeTab(activeId);
                  },
                },
              ]),
        ]
      : [],
  });

  async function restart() {
    if (!activeTab) return;
    setError(null);
    try {
      const restarted = await invoke<TerminalInfo>("terminal_restart", {
        id: activeTab.id,
        workspace: activeTab.workspace,
      });
      setRuntime((previous) => ({
        ...previous,
        [activeTab.id]: runtimeFromInfo(restarted),
      }));
      const term = termRef.current;
      if (term) {
        term.reset();
        await replaySnapshot(restarted.id, term);
        fitRef.current?.fit();
        term.focus();
      }
    } catch (failure) {
      setError(String(failure));
    }
  }

  async function stop() {
    if (!activeId) return;
    try {
      await invoke("terminal_stop", { id: activeId });
      setRuntime((previous) => ({
        ...previous,
        [activeId]: {
          running: false,
          exitCode: previous[activeId]?.exitCode ?? null,
          kind: previous[activeId]?.kind ?? "local",
          profileId: previous[activeId]?.profileId ?? null,
        },
      }));
    } catch (failure) {
      setError(String(failure));
    }
  }

  async function closeTab(id: string) {
    try {
      await invoke("terminal_stop", { id });
    } catch {
      // Closing a tab should still remove it from the UI.
    }
    removeTerminalTab(id);
    setRuntime((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  function onTabKeyDown(event: ReactKeyboardEvent, index: number) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (tabs.length === 0) return;
    event.preventDefault();
    const nextIndex =
      event.key === "ArrowRight"
        ? (index + 1) % tabs.length
        : (index - 1 + tabs.length) % tabs.length;
    const next = tabs[nextIndex];
    setActiveTerminalId(next.id);
    tabButtonRefs.current[next.id]?.focus();
  }

  if (!desktop) {
    return (
      <p className="p-3 text-xs text-muted-foreground">
        {t("终端仅桌面端可用")}
      </p>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-shortcut-scope="terminal"
    >
      <div
        role="tablist"
        aria-label={t("终端标签")}
        className="flex items-center gap-1 overflow-x-auto border-b border-border px-2 py-1"
      >
        {tabs.map((tab, index) => {
          const selected = tab.id === activeId;
          const state = runtime[tab.id];
          const isSsh = state?.kind === "ssh";
          const badge = t("SSH");
          // The close button names the tab exactly as the tab reads, so the
          // accessible name and the visible label never drift apart.
          const displayTitle = isSsh ? `${badge}: ${tab.title}` : tab.title;
          const closeLabel = t("关闭终端 {title}").replace(
            "{title}",
            displayTitle,
          );
          return (
            <div
              key={tab.id}
              className={`flex shrink-0 items-center rounded ${
                selected ? "bg-accent text-accent-foreground" : "hover:bg-accent"
              }`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                ref={(element) => {
                  tabButtonRefs.current[tab.id] = element;
                }}
                title={tab.workspace}
                onClick={() => setActiveTerminalId(tab.id)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
                className="flex items-center gap-1 px-2 py-1 text-[11px]"
              >
                {isSsh ? (
                  <span
                    className="rounded border border-border px-1 text-[10px] text-muted-foreground"
                    data-testid="terminal-ssh-badge"
                  >
                    {badge}:{" "}
                  </span>
                ) : null}
                <span className="max-w-36 truncate">{tab.title}</span>
                {state && !state.running ? (
                  <span className="text-[10px] text-muted-foreground">
                    {state.exitCode !== null
                      ? t("退出码 {code}").replace(
                          "{code}",
                          String(state.exitCode),
                        )
                      : t("已退出")}
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                aria-label={labeledBindingHint(
                  closeLabel,
                  closeTabBindings,
                  t("未绑定"),
                )}
                title={labeledBindingHint(
                  closeLabel,
                  closeTabBindings,
                  t("未绑定"),
                )}
                aria-keyshortcuts={
                  closeTabBindings.length > 0
                    ? closeTabBindings.map(ariaBinding).join(" ")
                    : undefined
                }
                onClick={() => void closeTab(tab.id)}
                className="rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          aria-label={labeledBindingHint(
            t("新建终端"),
            newTabBindings,
            t("未绑定"),
          )}
          title={labeledBindingHint(t("新建终端"), newTabBindings, t("未绑定"))}
          aria-keyshortcuts={
            newTabBindings.length > 0
              ? newTabBindings.map(ariaBinding).join(" ")
              : undefined
          }
          disabled={starting || tabs.length >= MAX_TABS}
          onClick={() => void createTab(workspace)}
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
        {tabs.length >= MAX_TABS ? (
          <span className="shrink-0 text-[10px] text-muted-foreground">
            {t("最多 {count} 个终端").replace("{count}", String(MAX_TABS))}
          </span>
        ) : null}
      </div>

      {activeTab ? (
        <div className="flex items-center gap-2 border-b border-border px-2 py-1 text-[11px] text-muted-foreground">
          <span className="min-w-0 flex-1 truncate" title={activeTab.workspace}>
            {activeIsSsh
              ? `${t("SSH")}: ${activeTab.title} · ${activeTab.workspace}`
              : `PowerShell · ${activeTab.workspace}`}
          </span>
          {activeRuntime && !activeRuntime.running ? (
            <span>
              {activeRuntime.exitCode !== null
                ? t("退出码 {code}").replace(
                    "{code}",
                    String(activeRuntime.exitCode),
                  )
                : t("已退出")}
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => void (activeRuntime?.running ? stop() : restart())}
            className="rounded border border-border px-1.5 py-0.5 hover:text-foreground"
          >
            {activeRuntime?.running ? t("停止") : t("重启")}
          </button>
          <button
            type="button"
            onClick={() => termRef.current?.clear()}
            className="rounded border border-border px-1.5 py-0.5 hover:text-foreground"
          >
            {t("清屏")}
          </button>
        </div>
      ) : null}

      {error ? (
        <div className="px-2 py-1 text-[11px] text-destructive">
          {t("终端启动失败：{message}").replace(
            "{message}",
            localizeBackendMessage(error, t),
          )}
          {activeTab ? (
            <button
              type="button"
              onClick={() => void restart()}
              className="ml-2 rounded border border-border px-1.5 py-0.5 hover:text-foreground"
            >
              {t("重启")}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void createTab(workspace)}
              className="ml-2 rounded border border-border px-1.5 py-0.5 hover:text-foreground"
            >
              {t("新建终端")}
            </button>
          )}
        </div>
      ) : null}
      {starting ? (
        <p className="px-2 py-1 text-[11px] text-muted-foreground">
          {t("启动中…")}
        </p>
      ) : null}

      {tabs.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-xs text-muted-foreground">
          <p>{t("还没有终端。")}</p>
          <button
            type="button"
            onClick={() => void createTab(workspace)}
            className="rounded border border-border px-2 py-1 hover:text-foreground"
          >
            {t("新建终端")}
          </button>
        </div>
      ) : null}

      <div
        ref={hostRef}
        aria-label={t("终端")}
        className={`min-h-0 flex-1 overflow-hidden bg-background p-1 ${
          tabs.length === 0 ? "hidden" : ""
        }`}
      />
    </div>
  );
}
