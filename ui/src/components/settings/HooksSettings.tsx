import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getPlatformCapabilities } from "../../platform/policy";
import { logError } from "../../log";
import { useAppStore } from "../../state/store";
import { useT } from "../../i18n";
import {
  hookEventCounts,
  hookEventFired,
  hookEventKnown,
} from "../../hookEvents";

interface HookInfo {
  source: string;
  event: string;
  matcher?: string;
  kind: string;
  detail: string;
}

export function HooksSettings() {
  const t = useT();
  const workspace = useAppStore((state) => state.workspace);
  const [hooks, setHooks] = useState<HookInfo[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [workspaceTrusted, setWorkspaceTrusted] = useState<boolean | null>(
    null,
  );

  useEffect(() => {
    if (!getPlatformCapabilities().desktop || !workspace) {
      setWorkspaceTrusted(null);
      return;
    }
    let cancelled = false;
    void invoke<string | null>("workspace_trust_status", { workspace })
      .then((status) => {
        if (!cancelled) {
          setWorkspaceTrusted(
            status === "trusted"
              ? true
              : status === "untrusted"
                ? false
                : null,
          );
        }
      })
      .catch(() => {
        if (!cancelled) setWorkspaceTrusted(null);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace]);

  useEffect(() => {
    if (!getPlatformCapabilities().desktop || !workspace) {
      setLoaded(true);
      setError(null);
      return;
    }
    let cancelled = false;
    setError(null);
    void invoke<HookInfo[]>("list_hooks", { workspace })
      .then((entries) => {
        if (!cancelled) setHooks(Array.isArray(entries) ? entries : []);
      })
      .catch((loadError) => {
        logError("list-hooks", loadError);
        if (!cancelled) {
          setHooks([]);
          setError(
            loadError instanceof Error ? loadError.message : String(loadError),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace]);

  if (!getPlatformCapabilities().desktop) {
    return (
      <p className="text-sm text-muted-foreground">
        Hooks 列表仅桌面端可用；配置文件位于项目的 .claude 目录。
      </p>
    );
  }

  return (
    <div className="space-y-4 text-sm">
      <p className="text-xs text-muted-foreground">
        Hooks 来自项目的
        <code className="mx-1 rounded bg-muted px-1">.claude/settings.json</code>
        与用户目录的 Claude 设置，以及已启用 Claude 插件的
        <code className="mx-1 rounded bg-muted px-1">hooks/hooks.json</code>
        。项目设置修改后重新打开会话生效；插件启用/停用或插件 hooks 内容变更会自动失效缓存（无需重启）；用户
        <code className="mx-1 rounded bg-muted px-1">settings.json</code>
        中非插件 hooks 的修改仍需重启应用。
      </p>
      <p className="text-[11px] text-muted-foreground">
        Claude Code 定义了 {hookEventCounts().total} 个事件，Zoder 当前触发{" "}
        {hookEventCounts().fired} 个；标记“未触发”的事件写在配置里会被忽略。
      </p>

      {workspaceTrusted === false ? (
        <p
          role="alert"
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
        >
          {t("此工作区未受信任，项目 hooks 只展示、不会执行。")}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          Hooks 加载失败：{error}
        </p>
      ) : null}

      {!loaded ? (
        <p className="text-xs text-muted-foreground">加载中…</p>
      ) : hooks.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          当前工作区没有检测到 Claude hooks。
        </p>
      ) : (
        <div className="space-y-2">
          {hooks.map((hook, index) => (
            <div
              key={`${hook.source}-${hook.event}-${index}`}
              className="rounded-md border border-border p-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                  {hook.source}
                </span>
                <span className="font-medium">{hook.event}</span>
                {!hookEventKnown(hook.event) ? (
                  <span
                    className="rounded border border-amber-500/40 px-1.5 py-0.5 text-xs text-amber-600 dark:text-amber-400"
                    title="不是 Claude Code 已知事件名"
                  >
                    未知事件
                  </span>
                ) : !hookEventFired(hook.event) ? (
                  <span
                    className="rounded border border-amber-500/40 px-1.5 py-0.5 text-xs text-amber-600 dark:text-amber-400"
                    title="该事件由 Claude Code 定义，但 Zoder 的后端不会触发"
                  >
                    未触发
                  </span>
                ) : null}
                <span className="rounded border border-border px-1.5 py-0.5 text-xs">
                  {hook.kind}
                </span>
                {hook.matcher ? (
                  <span className="text-xs text-muted-foreground">
                    matcher: {hook.matcher}
                  </span>
                ) : null}
              </div>
              {hook.detail ? (
                <p className="mt-2 truncate font-mono text-xs text-muted-foreground">
                  {hook.detail}
                </p>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
