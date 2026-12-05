import { useState } from "react";
import { Check, Copy } from "lucide-react";
import type { DiffFile } from "../acp/transcript";
import { useT } from "../i18n";
import { DiffView } from "./DiffView";

const STATUS_LABEL: Record<string, string> = {
  pending: "等待中",
  in_progress: "执行中",
  completed: "已完成",
  failed: "失败",
};

export interface ToolCallCardProps {
  itemId?: string;
  defaultOpen?: boolean;
  title: string;
  status: string;
  output?: string;
  diffs?: DiffFile[];
  onSwitchToApprove?: () => void;
}

const AUTO_DENIED_MARKER = "Command policy requires approval";

export function ToolCallCard({
  itemId,
  defaultOpen = false,
  title,
  status,
  output,
  diffs,
  onSwitchToApprove,
}: ToolCallCardProps) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const autoDenied = output?.includes(AUTO_DENIED_MARKER) ?? false;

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
          <pre className="max-h-64 overflow-auto px-3 py-2 font-mono text-xs whitespace-pre-wrap">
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
