import { useCallback, useEffect, useState } from "react";
import { FolderLock } from "lucide-react";
import { useT } from "../../i18n";
import { logError } from "../../log";
import { useAppStore } from "../../state/store";
import {
  listWorkspaceTrust,
  setWorkspaceTrust,
  type TrustEntry,
} from "../../workspaceTrust";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function WorkspaceTrustSettings() {
  const t = useT();
  const [entries, setEntries] = useState<TrustEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const [reloadToken, setReloadToken] = useState(0);
  const refreshWorkspaceTrust = useAppStore(
    (state) => state.refreshWorkspaceTrust,
  );

  useEffect(() => {
    let cancelled = false;
    setError(null);
    void listWorkspaceTrust()
      .then((next) => {
        if (!cancelled) setEntries(Array.isArray(next) ? next : []);
      })
      .catch((loadError) => {
        logError("list-workspace-trust", loadError);
        if (!cancelled) {
          setEntries([]);
          setError(errorMessage(loadError));
        }
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  const toggle = useCallback(
    async (entry: TrustEntry) => {
      setPending((current) => new Set(current).add(entry.path));
      setError(null);
      try {
        await setWorkspaceTrust(entry.path, entry.trust !== "trusted");
        await refreshWorkspaceTrust();
        setReloadToken((token) => token + 1);
      } catch (writeError) {
        logError("set-workspace-trust", writeError);
        setError(errorMessage(writeError));
      } finally {
        setPending((current) => {
          const next = new Set(current);
          next.delete(entry.path);
          return next;
        });
      }
    },
    [refreshWorkspaceTrust],
  );

  return (
    <div className="space-y-4 text-sm">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <FolderLock className="h-4 w-4 text-muted-foreground" />
          {t("工作区信任")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            "信任后才会加载此工作区中项目可控的指令、技能、hooks、插件与 MCP。",
          )}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("修改后对新会话生效")}
        </p>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {t("加载失败：{message}", { message: error })}
        </p>
      ) : null}

      {!loaded ? (
        <p className="text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : entries.length === 0 && !error ? (
        <p className="text-xs text-muted-foreground">
          {t("还没有工作区信任记录。")}
        </p>
      ) : (
        <div className="space-y-2">
          {entries.map((entry) => {
            const trusted = entry.trust === "trusted";
            return (
              <div
                key={entry.path}
                className="flex items-center justify-between gap-3 rounded-md border border-border p-3"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="truncate font-mono text-xs"
                    title={entry.path}
                  >
                    {entry.path}
                  </span>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 text-xs ${
                      trusted
                        ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                        : "border-amber-500/40 text-amber-600 dark:text-amber-400"
                    }`}
                  >
                    {trusted ? t("已信任") : t("未信任")}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={pending.has(entry.path)}
                  onClick={() => void toggle(entry)}
                  className="shrink-0 rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  {trusted ? t("不信任") : t("信任")}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
