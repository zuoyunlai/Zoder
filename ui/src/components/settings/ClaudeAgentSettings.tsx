import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Bot } from "lucide-react";
import { getPlatformCapabilities } from "../../platform/policy";
import { logError } from "../../log";
import { useAppStore } from "../../state/store";
import { useT } from "../../i18n";

interface ClaudeAgentInfo {
  name: string;
  description: string;
  model?: string | null;
  tools: string[];
  disallowedTools: string[];
  skills: string[];
  memory?: string | null;
  permissionMode?: string | null;
  background: boolean;
  isolation?: string | null;
  color?: string | null;
  global: boolean;
  path: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function Field({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <span className="text-[11px] text-muted-foreground">
      {label}: {value}
    </span>
  );
}

export function ClaudeAgentSettings() {
  const t = useT();
  const workspace = useAppStore((state) => state.workspace);
  const [agents, setAgents] = useState<ClaudeAgentInfo[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!getPlatformCapabilities().desktop) {
      setLoaded(true);
      setError(null);
      return;
    }
    if (!workspace) {
      setLoaded(true);
      setAgents([]);
      return;
    }
    let cancelled = false;
    setLoaded(false);
    setError(null);
    void invoke<ClaudeAgentInfo[]>("list_claude_agents", { workspace })
      .then((list) => {
        if (!cancelled) {
          setAgents(Array.isArray(list) ? list : []);
          setLoaded(true);
        }
      })
      .catch((loadError) => {
        logError("list-claude-agents", loadError);
        if (!cancelled) {
          setAgents([]);
          setError(errorMessage(loadError));
          setLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspace]);

  return (
    <div className="space-y-4">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Bot className="h-4 w-4 text-muted-foreground" />
          {t("子代理")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            "读取 .claude/agents/ 下的代理定义，只读展示；修改文件后重新打开设置即可刷新。",
          )}
        </p>
      </div>

      {!getPlatformCapabilities().desktop ? (
        <p className="text-sm text-muted-foreground">
          {t("仅桌面版可读取代理定义。")}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {t("无法读取代理定义：{message}", { message: error })}
        </p>
      ) : null}

      {loaded && !error && agents.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("还没有代理定义。在 .claude/agents/ 下新建 <name>.md。")}
        </p>
      ) : null}

      {!loaded ? (
        <p className="text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : null}

      <ul className="space-y-2">
        {agents.map((agent) => (
          <li
            key={agent.path}
            className="rounded-lg border border-border px-3 py-2.5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-medium">{agent.name}</span>
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {agent.global ? t("全局") : t("当前工作区")}
              </span>
              {agent.model ? (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {agent.model}
                </span>
              ) : null}
              {agent.background ? (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {t("后台运行")}
                </span>
              ) : null}
              {agent.isolation ? (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {t("隔离")}: {agent.isolation}
                </span>
              ) : null}
            </div>
            {agent.description ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {agent.description}
              </p>
            ) : null}
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
              {agent.memory ? (
                <Field label={t("记忆")} value={agent.memory} />
              ) : null}
              {agent.permissionMode ? (
                <Field
                  label={t("权限模式")}
                  value={agent.permissionMode}
                />
              ) : null}
              {agent.tools.length > 0 ? (
                <Field label={t("工具")} value={agent.tools.join(", ")} />
              ) : null}
              {agent.skills.length > 0 ? (
                <Field
                  label={t("已预加载技能")}
                  value={agent.skills.join(", ")}
                />
              ) : null}
            </div>
            <p className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
              {agent.path}
            </p>
          </li>
        ))}
      </ul>

      <p className="text-[11px] text-muted-foreground">
        {t(
          "已执行：model、skills 预加载、tools/disallowedTools、permissionMode、maxTurns、memory、isolation: worktree；background 在异步 delegate 下默认生效。",
        )}
      </p>
    </div>
  );
}
