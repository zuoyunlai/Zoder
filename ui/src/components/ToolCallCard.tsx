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
  title: string;
  status: string;
  output?: string;
  diffs?: DiffFile[];
  onSwitchToApprove?: () => void;
}

const AUTO_DENIED_MARKER = "Command policy requires approval";

export function ToolCallCard({
  title,
  status,
  output,
  diffs,
  onSwitchToApprove,
}: ToolCallCardProps) {
  const t = useT();
  const autoDenied = output?.includes(AUTO_DENIED_MARKER) ?? false;

  return (
    <details
      className="rounded-md border border-border bg-card text-sm"
      open={autoDenied ? true : undefined}
    >
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2">
        <span className="font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">
          {t(STATUS_LABEL[status] ?? status)}
        </span>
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
        <pre className="max-h-64 overflow-auto border-t border-border px-3 py-2 font-mono text-xs whitespace-pre-wrap">
          {output}
        </pre>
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
