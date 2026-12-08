import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getPlatformCapabilities } from "../../platform/policy";
import { logError } from "../../log";
import { useT } from "../../i18n";

export interface TrustEntry {
  path: string;
  trust: "trusted" | "untrusted";
}

export function WorkspaceTrustSettings() {
  const t = useT();
  const [entries, setEntries] = useState<TrustEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const list = await invoke<TrustEntry[]>("list_workspace_trust");
      setEntries(Array.isArray(list) ? list : []);
      setError(null);
    } catch (loadError) {
      logError("list-workspace-trust", loadError);
      setError(
        t("读取工作区信任失败：{message}", {
          message:
            loadError instanceof Error ? loadError.message : String(loadError),
        }),
      );
    } finally {
      setLoaded(true);
    }
  }

  useEffect(() => {
    if (!getPlatformCapabilities().desktop) {
      setLoaded(true);
      return;
    }
    void load();
  }, []);

  async function toggle(entry: TrustEntry) {
    try {
      await invoke("set_workspace_trust", {
        workspace: entry.path,
        trusted: entry.trust !== "trusted",
      });
      await load();
    } catch (toggleError) {
      logError("set-workspace-trust", toggleError);
      setError(
        t("更新工作区信任失败：{message}", {
          message:
            toggleError instanceof Error
              ? toggleError.message
              : String(toggleError),
        }),
      );
    }
  }

  if (!getPlatformCapabilities().desktop) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("工作区信任仅桌面端可用。")}
      </p>
    );
  }

  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">
        {t(
          "项目指令、技能、hooks 与插件只在受信任的工作区加载；命令仍以你的权限运行。",
        )}
      </p>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {!loaded ? (
        <p className="text-xs text-muted-foreground">{t("正在读取…")}</p>
      ) : entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("暂无工作区信任记录。")}
        </p>
      ) : (
        <ul className="space-y-2">
          {entries.map((entry) => (
            <li
              key={entry.path}
              className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-xs" title={entry.path}>
                  {entry.path}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {entry.trust === "trusted" ? t("已信任") : t("不加载")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void toggle(entry)}
                className="shrink-0 rounded-md border border-border px-2 py-1 text-xs hover:bg-muted"
              >
                {entry.trust === "trusted" ? t("撤销信任") : t("信任")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
