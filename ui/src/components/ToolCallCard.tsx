import { memo, useState } from "react";
import { Check, Copy } from "lucide-react";
import type {
  DiffFile,
  SubagentProgress,
  ToolOutcome,
} from "../acp/transcript";
import { REMOTE_UNAVAILABLE_TEXT, useLanguage, useT } from "../i18n";
import { useFeature } from "../features";
import { useAppStore } from "../state/store";
import { languageFromToolTitle } from "../highlight";
import { useToolCallTitlesEnabled } from "../preferences";
import { localizedToolTitle } from "../toolTitle";
import { detectLocalPreviewUrl } from "../preview";
import { HighlightedCode } from "./HighlightedCode";
import {
  ToolResultSlot,
  TOOL_RESULT_AFTER_OUTPUT,
  TOOL_RESULT_BEFORE_OUTPUT,
} from "../extensionPoints/toolResults";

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
  rawInput?: Record<string, unknown>;
  outcome?: ToolOutcome;
  toolName?: string;
  extensionName?: string;
  toolKind?: string;
  meta?: Record<string, unknown>;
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
  rawInput,
  outcome,
  toolName,
  extensionName,
  toolKind,
  meta,
  subagent,
  onSwitchToApprove,
  onAlwaysAllow,
  onPreview,
}: ToolCallCardProps) {
  const t = useT();
  const language = useLanguage();
  const toolCallTitles = useToolCallTitlesEnabled();
  const subagentEnabled = useFeature("SubagentTasks");
  const previewEnabled = useFeature("Preview");
  const isRemote = useAppStore((state) => state.workspaceScope) === "remote";
  const visibleSubagent = subagentEnabled ? subagent : undefined;
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const autoDenied = output?.includes(AUTO_DENIED_MARKER) ?? false;
  const outputLanguage = output ? languageFromToolTitle(title) : null;
  const shownTitle = toolCallTitles
    ? localizedToolTitle(
        { title, toolName, extensionName, rawInput, toolKind },
        language,
      )
    : title;
  const previewTarget = output ? detectLocalPreviewUrl(output) : null;
  const longOutput = output
    ? output.split("\n").length > 16 || output.length > 1200
    : false;
  const subagentDone = visibleSubagent
    ? visibleSubagent.completed + visibleSubagent.failed
    : 0;
  const extensionProps: ToolCallCardProps = {
    itemId,
    defaultOpen,
    title,
    status,
    output,
    diffs,
    rawInput,
    outcome,
    toolName,
    extensionName,
    toolKind,
    meta,
    subagent,
    onSwitchToApprove,
    onAlwaysAllow,
    onPreview,
  };
  const outcomeTone =
    outcome?.code === "tool_error" || outcome?.code === "parse_error"
      ? "border-destructive/40 text-destructive"
      : "border-amber-500/40 text-amber-600 dark:text-amber-400";
  // Only a tool that has not finished yet can still be allowed up front; on a
  // completed or failed card the button reads like a pending approval.
  const alwaysAllow =
    onAlwaysAllow &&
    (status === "pending" || status === "in_progress" || status === "running")
      ? onAlwaysAllow
      : undefined;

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
      className="rounded-xl border border-border/70 bg-card text-sm shadow-[var(--shadow-raised)]"
      open={autoDenied || defaultOpen ? true : undefined}
    >
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2">
        <span className="min-w-0 flex-1 truncate font-medium">{shownTitle}</span>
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
            // Remote scope: `preview_open` and `prepare_workspace_html` are
            // local-scope commands, so the button could only ever produce a refusal
            // (R3b F-14). Disabled with the reason, no new dialog.
            disabled={isRemote}
            title={isRemote ? t(REMOTE_UNAVAILABLE_TEXT) : t("预览")}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onPreview(previewTarget.port);
            }}
            className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t("预览")}
          </button>
        ) : null}
        {alwaysAllow ? (
          <button
            type="button"
            aria-label={t("始终允许此工具")}
            title={t("始终允许此工具")}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              alwaysAllow();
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
      <ToolResultSlot
        point={TOOL_RESULT_BEFORE_OUTPUT}
        props={extensionProps}
      />
      {rawInput && Object.keys(rawInput).length > 0 ? (
        <div className="border-t border-border px-3 py-2">
          <p className="text-[11px] text-muted-foreground">{t("原始调用")}</p>
          <pre className="mt-1 max-h-48 overflow-auto font-mono text-xs whitespace-pre-wrap">
            {typeof rawInput.command === "string" && rawInput.command.trim()
              ? rawInput.command
              : JSON.stringify(rawInput, null, 2)}
          </pre>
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
      <ToolResultSlot point={TOOL_RESULT_AFTER_OUTPUT} props={extensionProps} />
    </details>
  );
}

export const ToolCallCard = memo(ToolCallCardComponent);
