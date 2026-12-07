import { memo, useState } from "react";
import { Check, Copy } from "lucide-react";
import type { DiffFile, ToolOutcome } from "../acp/transcript";
import { useT } from "../i18n";
import { DiffView } from "./DiffView";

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

export interface ToolCallCardProps {
  itemId?: string;
  defaultOpen?: boolean;
  title: string;
  status: string;
  output?: string;
  diffs?: DiffFile[];
  outcome?: ToolOutcome;
  onSwitchToApprove?: () => void;
  onAlwaysAllow?: () => void;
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
  onSwitchToApprove,
  onAlwaysAllow,
}: ToolCallCardProps) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const autoDenied = output?.includes(AUTO_DENIED_MARKER) ?? false;
  const longOutput = output
    ? output.split("\n").length > 16 || output.length > 1200
    : false;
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
        {outcome ? (
          <span
            className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] ${outcomeTone}`}
            title={outcome.source ? `${outcome.code} · ${outcome.source}` : outcome.code}
          >
            {t(OUTCOME_LABEL[outcome.code] ?? outcome.code)}
          </span>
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
            {output}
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
