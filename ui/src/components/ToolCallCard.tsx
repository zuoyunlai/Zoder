import type { DiffFile } from "../acp/transcript";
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
}

export function ToolCallCard({
  title,
  status,
  output,
  diffs,
}: ToolCallCardProps) {
  return (
    <details className="rounded-md border border-border bg-card text-sm">
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2">
        <span className="font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">
          {STATUS_LABEL[status] ?? status}
        </span>
      </summary>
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
