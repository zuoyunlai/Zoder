import { useEffect, useState } from "react";
import { Puzzle, RefreshCw, Trash2 } from "lucide-react";
import { useAppStore } from "../../state/store";
import {
  extensionKindLabel,
  extensionName,
  type ExtensionEntry,
} from "../../extensions";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function ExtensionSettings() {
  const listExtensions = useAppStore((state) => state.listExtensions);
  const setExtensionEnabled = useAppStore((state) => state.setExtensionEnabled);
  const removeExtension = useAppStore((state) => state.removeExtension);

  const [entries, setEntries] = useState<ExtensionEntry[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    try {
      const result = await listExtensions();
      setEntries(result.extensions);
      setWarnings(result.warnings);
      setError(null);
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function toggle(entry: ExtensionEntry, enabled: boolean) {
    if (!entry.configKey) return;
    setBusyKey(entry.configKey);
    setError(null);
    setMessage(null);
    try {
      await setExtensionEnabled(entry.configKey, enabled);
      await refresh();
    } catch (toggleError) {
      setError(errorMessage(toggleError));
    } finally {
      setBusyKey(null);
    }
  }

  async function remove(entry: ExtensionEntry) {
    if (!entry.configKey) return;
    const name = extensionName(entry.extension);
    if (!window.confirm(`移除扩展“${name}”？`)) return;
    setError(null);
    try {
      await removeExtension(entry.configKey);
      setMessage(`已移除扩展“${name}”`);
      await refresh();
    } catch (removeError) {
      setError(errorMessage(removeError));
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <Puzzle className="h-4 w-4 text-muted-foreground" />
            扩展
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            内置后端加载的工具扩展；关闭后新会话不再启用，重启应用完全生效。
          </p>
        </div>
        <button
          type="button"
          aria-label="刷新扩展"
          title="刷新"
          onClick={() => void refresh()}
          disabled={loading}
          className="shrink-0 rounded-md border border-border p-1.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      {warnings.length > 0 ? (
        <div
          role="status"
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
        >
          {warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : null}

      {loading ? (
        <p className="text-xs text-muted-foreground">加载中…</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">还没有配置扩展。</p>
      ) : (
        <ul className="space-y-2">
          {entries.map((entry, index) => {
            const name = extensionName(entry.extension);
            const key = entry.configKey ?? `${entry.extension.type}-${index}`;
            return (
              <li
                key={key}
                className="flex items-start justify-between gap-3 rounded-lg border border-border px-3 py-2.5"
              >
                <label className="flex min-w-0 items-start gap-2">
                  <input
                    type="checkbox"
                    aria-label={`启用 ${name}`}
                    checked={entry.enabled}
                    disabled={!entry.configKey || busyKey === entry.configKey}
                    onChange={(event) =>
                      void toggle(entry, event.target.checked)
                    }
                    className="mt-0.5"
                  />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {name}
                      </span>
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        {extensionKindLabel(entry.extension.type)}
                      </span>
                    </span>
                    {entry.extension.description ? (
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        {entry.extension.description}
                      </span>
                    ) : null}
                  </span>
                </label>
                {entry.configKey ? (
                  <button
                    type="button"
                    aria-label={`移除 ${name}`}
                    title="移除"
                    onClick={() => void remove(entry)}
                    className="shrink-0 rounded-md border border-border px-2 py-1 text-xs text-destructive"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="text-sm text-muted-foreground">{message}</p>
      ) : null}
    </div>
  );
}
