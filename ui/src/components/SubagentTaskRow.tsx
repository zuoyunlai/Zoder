import type { SubagentTask, SubagentTaskStatus } from "../acp/transcript";
import { useT } from "../i18n";

export const TASK_LABEL: Record<SubagentTaskStatus, string> = {
  pending: "等待中",
  running: "执行中",
  completed: "已完成",
  failed: "失败",
};

export const TASK_DOT: Record<SubagentTaskStatus, string> = {
  pending: "bg-muted-foreground/40",
  running: "bg-sky-500 animate-pulse",
  completed: "bg-emerald-500",
  failed: "bg-destructive",
};

export function SubagentTaskRow({ task }: { task: SubagentTask }) {
  const t = useT();
  const longOutput = task.output
    ? task.output.includes("\n") || task.output.length > 160
    : false;
  return (
    <li className="flex items-start gap-2">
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
}
