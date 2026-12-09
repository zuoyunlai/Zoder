import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Info,
  RefreshCw,
} from "lucide-react";
import { useFeature } from "../features";
import { useT } from "../i18n";
import {
  fileDiagnostics,
  isDiagnosticsSource,
  type DiagnosticSeverity,
  type LspDiagnostic,
} from "../lsp";
import { getPlatformCapabilities } from "../platform/policy";
import { fileOutline, symbolKindLabel, type WorkspaceSymbol } from "../symbols";

export interface FileOutlineProps {
  workspace: string;
  path: string;
  onSelect: (line: number) => void;
}

function severityLabel(severity: DiagnosticSeverity): string {
  switch (severity) {
    case "error":
      return "错误";
    case "warning":
      return "警告";
    case "hint":
      return "提示";
    default:
      return "信息";
  }
}

function SeverityIcon({ severity }: { severity: DiagnosticSeverity }) {
  if (severity === "error") {
    return (
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
    );
  }
  if (severity === "warning") {
    return (
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
    );
  }
  return <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-500" />;
}

export function FileOutline({
  workspace,
  path,
  onSelect,
}: FileOutlineProps) {
  const t = useT();
  const platform = getPlatformCapabilities();
  const lspEnabled = useFeature("LspDiagnostics");
  const [symbols, setSymbols] = useState<WorkspaceSymbol[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(true);
  const [reloadToken, setReloadToken] = useState(0);
  const [diagnosticsToken, setDiagnosticsToken] = useState(0);
  const forceDiagnostics = useRef(false);
  const [filter, setFilter] = useState("");
  const [diagnostics, setDiagnostics] = useState<LspDiagnostic[] | null>(
    null,
  );
  const [diagnosticsServer, setDiagnosticsServer] = useState<string | null>(
    null,
  );
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);

  useEffect(() => {
    setOpen(true);
    setFilter("");
  }, [workspace, path]);

  useEffect(() => {
    let cancelled = false;
    setSymbols(null);
    setFailed(false);
    void fileOutline(workspace, path)
      .then((found) => {
        if (!cancelled) setSymbols(found);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, path, reloadToken]);

  useEffect(() => {
    setDiagnostics(null);
    setDiagnosticsServer(null);
    if (!lspEnabled || !platform.workspaceFiles) {
      setDiagnosticsLoading(false);
      return;
    }
    let cancelled = false;
    const force = forceDiagnostics.current;
    forceDiagnostics.current = false;
    setDiagnosticsLoading(true);
    void fileDiagnostics(workspace, path, undefined, force)
      .then((result) => {
        if (cancelled) return;
        setDiagnostics(result.available ? result.diagnostics : []);
        setDiagnosticsServer(result.available ? result.server : null);
        setDiagnosticsLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setDiagnostics([]);
        setDiagnosticsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    workspace,
    path,
    reloadToken,
    diagnosticsToken,
    lspEnabled,
    platform.workspaceFiles,
  ]);

  useEffect(() => {
    if (!platform.workspaceFiles) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let timer: number | undefined;
    const target = path.replace(/\\/g, "/");
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      if (disposed) return;
      unlisten = await listen<string[]>("workspace-changed", (event) => {
        const paths = Array.isArray(event.payload) ? event.payload : [];
        const changed =
          paths.length === 0
            ? [target]
            : paths.filter(
                (entry) =>
                  isDiagnosticsSource(entry) ||
                  entry.replace(/\\/g, "/") === target,
              );
        if (changed.length === 0) return;
        const targetChanged =
          paths.length === 0 ||
          changed.some((entry) => entry.replace(/\\/g, "/") === target);
        const delay = changed.length > 20 ? 1500 : 300;
        if (timer) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          timer = undefined;
          if (targetChanged) {
            setReloadToken((value) => value + 1);
          } else {
            forceDiagnostics.current = true;
            setDiagnosticsToken((value) => value + 1);
          }
        }, delay);
      });
    })();
    return () => {
      disposed = true;
      unlisten?.();
      if (timer) window.clearTimeout(timer);
    };
  }, [path]);

  const problemCount = diagnostics?.length ?? 0;
  if (
    (failed || (symbols !== null && symbols.length === 0)) &&
    problemCount === 0
  ) {
    return null;
  }

  const needle = filter.trim().toLowerCase();
  const visible = symbols
    ? needle
      ? symbols.filter((symbol) => {
          const label = t(symbolKindLabel(symbol.kind)).toLowerCase();
          return (
            symbol.name.toLowerCase().includes(needle) ||
            symbol.kind.toLowerCase().includes(needle) ||
            label.includes(needle)
          );
        })
      : symbols
    : [];

  return (
    <div className="border-b border-border">
      <div className="flex items-center justify-between border-b border-border pr-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="flex flex-1 items-center gap-1.5 px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
          <span className="font-medium">{t("大纲")}</span>
          {symbols ? (
            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground">
              {symbols.length}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          aria-label={t("刷新大纲")}
          title={t("刷新大纲")}
          onClick={() => {
            forceDiagnostics.current = true;
            setReloadToken((value) => value + 1);
          }}
          className="rounded p-1 text-muted-foreground hover:text-foreground"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>
      {open ? (
        <div>
          {symbols && symbols.length > 0 ? (
            <div className="px-3 pt-1">
              <input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={t("筛选符号")}
                aria-label={t("筛选符号")}
                className="w-full rounded-md border border-input bg-background px-2 py-0.5 text-xs"
              />
            </div>
          ) : null}
          <div className="max-h-48 overflow-auto">
            {symbols === null ? (
              <p className="px-3 py-1 text-[11px] text-muted-foreground">
                {t("加载中…")}
              </p>
            ) : visible.length === 0 ? (
              <p className="px-3 py-1 text-[11px] text-muted-foreground">
                {t("没有匹配的符号")}
              </p>
            ) : (
              <ul className="pb-1">
                {visible.map((symbol, index) => (
                  <li key={`${symbol.kind}-${symbol.name}-${symbol.line}-${index}`}>
                    <button
                      type="button"
                      onClick={() => onSelect(symbol.line)}
                      title={symbol.signature}
                      className="flex w-full items-center gap-2 px-3 py-1 text-left text-xs hover:bg-accent"
                    >
                      <span className="w-8 shrink-0 text-right font-mono text-[10px] text-muted-foreground">
                        {symbol.line}
                      </span>
                      <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                        {t(symbolKindLabel(symbol.kind))}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        {symbol.name}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {diagnosticsLoading ? (
            <p className="border-t border-border px-3 py-1 text-[11px] text-muted-foreground">
              {t("诊断分析中…")}
            </p>
          ) : null}
          {problemCount > 0 ? (
            <div className="border-t border-border">
              <div className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-muted-foreground">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                <span className="font-medium">{t("问题")}</span>
                <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground">
                  {problemCount}
                </span>
                {diagnosticsServer ? (
                  <span className="ml-auto truncate font-mono text-[10px]">
                    {diagnosticsServer}
                  </span>
                ) : null}
              </div>
              <ul className="max-h-40 overflow-auto pb-1">
                {(diagnostics ?? []).slice(0, 50).map((diagnostic, index) => (
                  <li key={`${diagnostic.line}-${diagnostic.column}-${index}`}>
                    <button
                      type="button"
                      onClick={() => onSelect(diagnostic.line)}
                      title={
                        diagnostic.source
                          ? `${t(severityLabel(diagnostic.severity))} · ${diagnostic.source}`
                          : t(severityLabel(diagnostic.severity))
                      }
                      className="flex w-full items-start gap-2 px-3 py-0.5 text-left text-xs hover:bg-accent"
                    >
                      <SeverityIcon severity={diagnostic.severity} />
                      <span className="w-8 shrink-0 text-right font-mono text-[10px] text-muted-foreground">
                        {diagnostic.line}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        {diagnostic.message}
                      </span>
                    </button>
                  </li>
                ))}
                {problemCount > 50 ? (
                  <li className="px-3 py-0.5 text-[11px] text-muted-foreground">
                    {t("还有 {count} 个问题", {
                      count: String(problemCount - 50),
                    })}
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
