import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getPlatformCapabilities } from "../../platform/policy";
import { HardDrive, Trash2 } from "lucide-react";
import { useT } from "../../i18n";
import { logError } from "../../log";

interface SnapshotUsage {
  root: string;
  workspaces: number;
  bytes: number;
}

interface SnapshotPrune {
  removed: number;
  bytes: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(1)} ${units[index]}`;
}

export function SnapshotSettings() {
  const t = useT();
  const [usage, setUsage] = useState<SnapshotUsage | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      setUsage(await invoke<SnapshotUsage>("snapshot_usage"));
      setError(null);
    } catch (loadError) {
      setError(String(loadError));
    }
  }

  useEffect(() => {
    if (getPlatformCapabilities().desktop) void load();
  }, []);

  async function openFolder() {
    if (!usage?.root) return;
    try {
      await invoke("reveal_path", { path: usage.root });
    } catch (openError) {
      setError(String(openError));
    }
  }

  async function prune() {
    if (!window.confirm(t("清理 30 天前的文件快照？此操作不可撤销。"))) {
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await invoke<SnapshotPrune>("snapshot_prune", {
        olderThanDays: 30,
      });
      setMessage(
        t("已清理 {count} 个工作区快照，释放 {size}", {
          count: String(result.removed),
          size: formatBytes(result.bytes),
        }),
      );
      await load();
    } catch (pruneError) {
      logError("snapshot-prune", pruneError);
      setError(String(pruneError));
    } finally {
      setBusy(false);
    }
  }

  if (!getPlatformCapabilities().desktop) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("文件快照仅在桌面端可用")}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <HardDrive className="h-4 w-4 text-muted-foreground" />
          {t("文件快照")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("每回合快照用于撤销；只保留最近 100 个检查点。")}
        </p>
      </div>
      {usage ? (
        <div className="rounded-md border border-border p-3 text-sm">
          <p>
            {t("占用 {size} · {count} 个工作区", {
              size: formatBytes(usage.bytes),
              count: String(usage.workspaces),
            })}
          </p>
          <p className="mt-1 break-all text-xs text-muted-foreground">
            {usage.root}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void openFolder()}
              className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
            >
              {t("打开快照目录")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void prune()}
              className="flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-destructive disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t("清理 30 天前的快照")}
            </button>
          </div>
        </div>
      ) : null}
      {message ? (
        <p className="text-xs text-emerald-600 dark:text-emerald-400">
          {message}
        </p>
      ) : null}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
