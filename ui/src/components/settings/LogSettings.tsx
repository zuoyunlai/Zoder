import { useEffect, useState } from "react";
import { errorText as errorMessage } from "../../errors";
import { RefreshCw, ScrollText, Trash2 } from "lucide-react";
import { getPlatformCapabilities } from "../../platform/policy";
import { useT } from "../../i18n";
import {
  clearLogs,
  formatLogSize,
  listLogs,
  readLog,
  type LogFile,
} from "../../logs";

export function LogSettings() {
  const t = useT();
  const [logs, setLogs] = useState<LogFile[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function open(name: string) {
    setSelected(name);
    setContent(await readLog(name));
  }

  async function refresh() {
    setBusy(true);
    setError(null);
    try {
      const files = await listLogs();
      setLogs(files);
      if (files.length > 0) {
        await open(files[0].name);
      } else {
        setSelected(null);
        setContent("");
      }
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    if (!window.confirm(t("清空所有诊断日志？"))) return;
    setError(null);
    try {
      const count = await clearLogs();
      setMessage(t("已清空 {count} 个日志文件", { count }));
      await refresh();
    } catch (clearError) {
      setError(errorMessage(clearError));
    }
  }

  useEffect(() => {
    if (getPlatformCapabilities().desktop) void refresh();
  }, []);

  if (!getPlatformCapabilities().desktop) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("诊断日志仅在桌面端可用")}
      </p>
    );
  }

  return (
    <div className="space-y-4 text-sm">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <ScrollText className="h-4 w-4 text-muted-foreground" />
          {t("诊断日志")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("日志文件位于数据目录的 logs 文件夹，按天轮转并保留 7 天。")}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={busy}
          className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {t("刷新")}
        </button>
        <button
          type="button"
          onClick={() => void clear()}
          disabled={busy || logs.length === 0}
          className="flex items-center gap-1.5 rounded-md border border-destructive/40 px-3 py-1.5 text-sm text-destructive disabled:opacity-50"
        >
          <Trash2 className="h-3.5 w-3.5" />
          {t("清空日志")}
        </button>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="text-xs text-muted-foreground">{message}</p>
      ) : null}

      {logs.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("日志为空")}</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-[14rem,1fr]">
          <ul className="space-y-1">
            {logs.map((log) => (
              <li key={log.name}>
                <button
                  type="button"
                  onClick={() => void open(log.name)}
                  aria-label={log.name}
                  aria-pressed={selected === log.name}
                  className={`w-full rounded-md border px-2 py-1.5 text-left text-xs ${
                    selected === log.name
                      ? "border-primary/50 bg-primary/10"
                      : "border-border hover:bg-accent/40"
                  }`}
                >
                  <span className="block truncate font-mono">{log.name}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    {formatLogSize(log.size)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background/60 p-3 font-mono text-[11px]">
            {content || t("选择要查看的日志文件")}
          </pre>
        </div>
      )}
    </div>
  );
}
