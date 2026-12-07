import { memo, useState } from "react";
import { Check, Copy } from "lucide-react";
import type {
  DiffFile,
  SubagentProgress,
  SubagentTaskStatus,
  ToolOutcome,
} from "../acp/transcript";
import { useT } from "../i18n";
import { useFeature } from "../features";
import { languageFromToolTitle } from "../highlight";
import { detectLocalPreviewUrl } from "../preview";
import { DiffView } from "./DiffView";
import { HighlightedCode } from "./HighlightedCode";

const STATUS_LABEL: Record<string, string> = {
  pending: "等待中",
  in_progress: "执行中",
  completed: "已完成",
  failed: "失败",
};

const OUTCOME_LABEL: Record<string, string> = {
  user_denied: "已拒绝",
  policy_denied: "策略拒绝",
  parse_error: "参数解析失败",
  tool_unavailable: "工具不可用",
  unhandled_tool: "未执行",
  tool_error: "执行失败",
  cancelled: "已取消",
  approval_expired: "审批已过期",
};

const TASK_LABEL: Record<SubagentTaskStatus, string> = {
  pending: "等待中",
  running: "执行中",
  completed: "已完成",
  failed: "失败",
};

const TASK_DOT: Record<SubagentTaskStatus, string> = {
  pending: "bg-muted-foreground/40",
  running: "bg-sky-500 animate-pulse",
  completed: "bg-emerald-500",
  failed: "bg-destructive",
};

export interface ToolCallCardProps {
  itemId?: string;
  defaultOpen?: boolean;
  title: string;
  status: string;
  output?: string;
  diffs?: DiffFile[];
  outcome?: ToolOutcome;
  subagent?: SubagentProgress;
  onSwitchToApprove?: () => void;
  onAlwaysAllow?: () => void;
  onPreview?: (port: number) => void;
}

const AUTO_DENIED_MARKER = "Command policy requires approval";

function ToolCallCardComponent({
  itemId,
  defaultOpen = false,
  title,
  status,
  output,
  diffs,
  outcome,
  subagent,
  onSwitchToApprove,
  onAlwaysAllow,
  onPreview,
}: ToolCallCardProps) {
  const t = useT();
  const subagentEnabled = useFeature("SubagentTasks");
  const previewEnabled = useFeature("Preview");
  const visibleSubagent = subagentEnabled ? subagent : undefined;
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const autoDenied = output?.includes(AUTO_DENIED_MARKER) ?? false;
  const outputLanguage = output ? languageFromToolTitle(title) : null;
  const previewTarget = output ? detectLocalPreviewUrl(output) : null;
  const longOutput = output
    ? output.split("\n").length > 16 || output.length > 1200
    : false;
  const subagentDone = visibleSubagent
    ? visibleSubagent.completed + visibleSubagent.failed
    : 0;
  const subagentPercent =
    visibleSubagent && visibleSubagent.total > 0
      ? Math.min(100, Math.round((subagentDone / visibleSubagent.total) * 100))
      : 0;
  const outcomeTone =
    outcome?.code === "tool_error" || outcome?.code === "parse_error"
      ? "border-destructive/40 text-destructive"
      : "border-amber-500/40 text-amber-600 dark:text-amber-400";

  async function copyOutput() {
    if (!output) return;
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  return (
    <details
      data-item-id={itemId}
      className="rounded-md border border-border bg-card text-sm"
      open={autoDenied || defaultOpen ? true : undefined}
    >
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2">
        <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {t(STATUS_LABEL[status] ?? status)}
        </span>
        {visibleSubagent ? (
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {visibleSubagent.state === "complete"
              ? t("子代理已完成")
              : t("{done}/{total} 完成", {
                  done: subagentDone,
                  total: visibleSubagent.total,
                })}
          </span>
        ) : null}
        {outcome ? (
          <span
            className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] ${outcomeTone}`}
            title={outcome.source ? `${outcome.code} · ${outcome.source}` : outcome.code}
          >
            {t(OUTCOME_LABEL[outcome.code] ?? outcome.code)}
          </span>
        ) : null}
        {onPreview && previewTarget && previewEnabled ? (
          <button
            type="button"
            aria-label={t("预览")}
            title={t("预览")}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onPreview(previewTarget.port);
            }}
            className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
          >
            {t("预览")}
          </button>
        ) : null}
        {onAlwaysAllow ? (
          <button
            type="button"
            aria-label={t("始终允许此工具")}
            title={t("始终允许此工具")}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onAlwaysAllow();
            }}
            className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
          >
            {t("始终允许此工具")}
          </button>
        ) : null}
        {output ? (
          <button
            type="button"
            aria-label={copied ? t("已复制") : t("复制输出")}
            title={copied ? t("已复制") : t("复制输出")}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              void copyOutput();
            }}
            className="flex shrink-0 items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
          >
            {copied ? (
              <Check className="h-3 w-3" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            {copied ? t("已复制") : t("复制")}
          </button>
        ) : null}
      </summary>
      {autoDenied ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
          {t("当前是 auto 模式，该命令需要审批后才能执行。")}
          {onSwitchToApprove ? (
            <button
              type="button"
              onClick={onSwitchToApprove}
              className="rounded-md border border-border px-2 py-0.5 text-foreground"
            >
              {t("切换到审批模式")}
            </button>
          ) : null}
        </div>
      ) : null}
      {visibleSubagent ? (
        <div className="border-t border-border px-3 py-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">{t("子代理任务")}</span>
            <span className="text-muted-foreground">
              {visibleSubagent.state === "complete" &&
              visibleSubagent.successRate !== undefined
                ? t("成功率 {rate}%", {
                    rate: Math.round(visibleSubagent.successRate),
                  })
                : t("{done}/{total} 完成", {
                    done: subagentDone,
                    total: visibleSubagent.total,
                  })}
            </span>
          </div>
          <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-muted">
            <span
              className={`block h-full rounded-full ${
                visibleSubagent.failed > 0 ? "bg-amber-500" : "bg-emerald-500"
              }`}
              style={{ width: `${subagentPercent}%` }}
            />
          </span>
          <ul
            aria-label={t("子代理任务")}
            className="mt-2 space-y-1 border-l border-border pl-2"
          >
            {visibleSubagent.tasks.map((task) => {
              const longOutput = task.output
                ? task.output.includes("\n") || task.output.length > 160
                : false;
              return (
                <li
                  key={task.id || task.name}
                  className="flex items-start gap-2"
                >
                  <span
                    className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                      TASK_DOT[task.status]
                    }`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate">{task.name}</span>
                      {task.durationSecs !== undefined ? (
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {task.durationSecs.toFixed(1)}s
                        </span>
                      ) : null}
                    </span>
                    {task.error ? (
                      <span className="block text-[11px] text-destructive">
                        {task.error}
                      </span>
                    ) : task.output ? (
                      longOutput ? (
                        <details className="mt-0.5">
                          <summary className="cursor-pointer text-[11px] text-muted-foreground">
                            {t("查看输出")}
                          </summary>
                          <pre className="mt-1 max-h-32 overflow-auto rounded bg-muted/50 p-1.5 font-mono text-[11px] whitespace-pre-wrap">
                            {task.output}
                          </pre>
                        </details>
                      ) : (
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {task.output}
                        </span>
                      )
                    ) : null}
                  </span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {t(TASK_LABEL[task.status])}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {output ? (
        <div className="border-t border-border">
          {longOutput ? (
            <div className="flex justify-end border-b border-border px-3 py-1">
              <button
                type="button"
                onClick={() => setExpanded((value) => !value)}
                className="rounded px-1 text-[11px] text-muted-foreground hover:text-foreground"
              >
                {expanded ? t("收起") : t("显示全部")}
              </button>
            </div>
          ) : null}
          <pre
            className={`overflow-auto px-3 py-2 font-mono text-xs whitespace-pre-wrap ${
              expanded ? "" : "max-h-64"
            }`}
          >
            {outputLanguage ? (
              <HighlightedCode code={output} language={outputLanguage} />
            ) : (
              output
            )}
          </pre>
        </div>
      ) : null}
      {diffs?.length ? (
        <div className="border-t border-border px-3 py-2">
          {diffs.map((diff, index) => (
            <DiffView key={`${diff.path}-${index}`} {...diff} />
          ))}
        </div>
      ) : null}
    </details>
  );
}

export const ToolCallCard = memo(ToolCallCardComponent);
