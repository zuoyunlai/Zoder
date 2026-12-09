import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useT } from "../i18n";

interface TerminalInfo {
  id: string;
  running: boolean;
  exitCode: number | null;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
}

type Xterm = import("@xterm/xterm").Terminal;

const INPUT_CHUNK_CHARS = 8 * 1024;

export function TerminalPanel({ workspace }: { workspace: string }) {
  const t = useT();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Xterm | null>(null);
  const fitRef = useRef<{ fit: () => void } | null>(null);
  const idRef = useRef<string | null>(null);
  const [info, setInfo] = useState<TerminalInfo | null>(null);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const desktop = isTauri();

  useEffect(() => {
    if (!desktop || !workspace) return;
    let disposed = false;
    let unlistenOutput: UnlistenFn | null = null;
    let unlistenExit: UnlistenFn | null = null;
    let observer: ResizeObserver | null = null;
    let dataDisposable: { dispose: () => void } | null = null;

    async function mount() {
      setStarting(true);
      setError(null);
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

        const started = await invoke<TerminalInfo>("terminal_start", {
          workspace,
        });
        if (disposed) return;
        idRef.current = started.id;
        setInfo(started);
        setExitCode(started.exitCode ?? null);
        const snapshot = await invoke<string>("terminal_snapshot", {
          id: started.id,
        });
        if (disposed) return;
        term.write(snapshot);
        fit.fit();
        void invoke<TerminalInfo>("terminal_resize", {
          id: started.id,
          cols: term.cols,
          rows: term.rows,
        })
          .then((resized) => {
            if (!disposed) setInfo(resized);
          })
          .catch(() => {
            // A resize failure keeps the previous size.
          });

        dataDisposable = term.onData((data) => {
          const id = idRef.current;
          if (!id) return;
          void (async () => {
            try {
              for (let offset = 0; offset < data.length; offset += INPUT_CHUNK_CHARS) {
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
        unlistenOutput = await listen<{ id: string; data: string }>(
          "terminal://output",
          (event) => {
            if (event.payload.id === idRef.current) {
              term.write(event.payload.data);
            }
          },
        );
        unlistenExit = await listen<{ id: string; code: number }>(
          "terminal://exit",
          (event) => {
            if (event.payload.id !== idRef.current) return;
            setExitCode(event.payload.code);
            setInfo((current) =>
              current
                ? { ...current, running: false, exitCode: event.payload.code }
                : current,
            );
          },
        );
        if (typeof ResizeObserver !== "undefined") {
          observer = new ResizeObserver(() => {
            fit.fit();
            const id = idRef.current;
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
      } catch (failure) {
        if (!disposed) setError(String(failure));
      } finally {
        if (!disposed) setStarting(false);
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
      idRef.current = null;
    };
    // workspace changes remount the panel; the Rust process keeps running.
  }, [desktop, workspace]);

  async function restart() {
    setError(null);
    try {
      termRef.current?.reset();
      const restarted = await invoke<TerminalInfo>("terminal_restart", {
        workspace,
      });
      idRef.current = restarted.id;
      setInfo(restarted);
      setExitCode(restarted.exitCode ?? null);
      const snapshot = await invoke<string>("terminal_snapshot", {
        id: restarted.id,
      });
      termRef.current?.write(snapshot);
      fitRef.current?.fit();
    } catch (failure) {
      setError(String(failure));
    }
  }

  async function stop() {
    const id = idRef.current;
    if (!id) return;
    try {
      await invoke("terminal_stop", { id });
      setInfo((current) =>
        current ? { ...current, running: false } : current,
      );
    } catch (failure) {
      setError(String(failure));
    }
  }

  if (!desktop) {
    return (
      <p className="p-3 text-xs text-muted-foreground">
        {t("终端仅桌面端可用")}
      </p>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-2 py-1 text-[11px] text-muted-foreground">
        <span className="min-w-0 flex-1 truncate" title={info?.cwd}>
          {info ? `${info.shell} · ${info.cwd}` : t("终端未运行")}
        </span>
        {exitCode !== null ? (
          <span>{t("退出码 {code}").replace("{code}", String(exitCode))}</span>
        ) : null}
        {info && info.cwd !== workspace ? (
          <button
            type="button"
            onClick={() => void restart()}
            className="rounded border border-border px-1.5 py-0.5 hover:text-foreground"
          >
            {t("在当前工作区重启")}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => void (info?.running ? stop() : restart())}
          className="rounded border border-border px-1.5 py-0.5 hover:text-foreground"
        >
          {info?.running ? t("停止") : t("重启")}
        </button>
        <button
          type="button"
          onClick={() => termRef.current?.clear()}
          className="rounded border border-border px-1.5 py-0.5 hover:text-foreground"
        >
          {t("清屏")}
        </button>
      </div>
      {error ? (
        <div className="px-2 py-1 text-[11px] text-destructive">
          {t("终端启动失败：{message}").replace("{message}", error)}
          <button
            type="button"
            onClick={() => void restart()}
            className="ml-2 rounded border border-border px-1.5 py-0.5 hover:text-foreground"
          >
            {t("重启")}
          </button>
        </div>
      ) : null}
      {starting ? (
        <p className="px-2 py-1 text-[11px] text-muted-foreground">
          {t("启动中…")}
        </p>
      ) : null}
      <div
        ref={hostRef}
        aria-label={t("终端")}
        className="min-h-0 flex-1 overflow-hidden bg-background p-1"
      />
    </div>
  );
}
