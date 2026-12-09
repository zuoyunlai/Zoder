import type {
  SubagentTaskStatus,
  TranscriptItem,
} from "../acp/transcript";
import { useFeature } from "../features";
import { useT } from "../i18n";
import type { LedgerReview, LedgerTaskStatus } from "../ledger";
import { subagentRuns, subagentTotals } from "../subagents";
import { useLedger } from "../useLedger";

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

const LEDGER_STATUS_LABEL: Record<LedgerTaskStatus, string> = {
  pending: "等待中",
  in_progress: "执行中",
  done: "已完成",
  blocked: "阻塞",
};

const LEDGER_STATUS_DOT: Record<LedgerTaskStatus, string> = {
  pending: "bg-muted-foreground/40",
  in_progress: "bg-sky-500 animate-pulse",
  done: "bg-emerald-500",
  blocked: "bg-destructive",
};

const LEDGER_REVIEW_LABEL: Record<LedgerReview, string> = {
  pending: "待审查",
  clean: "通过",
  issues: "有问题",
};

export interface SubagentPanelProps {
  items: TranscriptItem[];
  onReveal?: (itemId: string) => void;
  workspace?: string | null;
  revision?: number;
}

export function SubagentPanel({
  items,
  onReveal,
  workspace = null,
  revision = 0,
}: SubagentPanelProps) {
  const t = useT();
  const enabled = useFeature("SubagentTasks");
  const runs = subagentRuns(items);
  const totals = subagentTotals(runs);
  const { ledger } = useLedger(workspace, revision);
  const ledgerTasks = ledger?.tasks ?? [];
  if (!enabled || (runs.length === 0 && ledgerTasks.length === 0)) return null;

  const done = totals.completed + totals.failed;

  return (
    <details
      className="mx-auto w-full rounded-xl border border-border/70 bg-card text-xs"
      open={totals.running > 0 ? true : undefined}
    >
      <summary className="cursor-pointer px-3 py-2 font-medium">
        {runs.length > 0 ? t("子代理运行") : t("SDD 任务")}
        {runs.length > 0
          ? ` · ${t("{done}/{total} 完成", {
              done,
              total: totals.total,
            })}`
          : ""}
        {totals.failed > 0 ? (
          <span className="ml-2 text-destructive">
            {t("{count} 个失败", { count: totals.failed })}
          </span>
        ) : null}
      </summary>
      {runs.length > 0 ? (
      <ul className="space-y-2 border-t border-border px-3 py-2">
        {runs.map((run) => (
          <li key={run.itemId}>
            <button
              type="button"
              onClick={() => onReveal?.(run.itemId)}
              className="max-w-full truncate text-left font-medium hover:underline"
            >
              {run.title}
            </button>
            <ul
              aria-label={t("子代理任务")}
              className="mt-1 space-y-1 border-l border-border pl-2"
            >
              {run.progress.tasks.map((task) => {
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
          </li>
        ))}
      </ul>
      ) : null}
      {ledgerTasks.length > 0 ? (
        <div className="border-t border-border px-3 py-2">
          {runs.length > 0 ? (
            <p className="font-medium">{t("SDD 任务")}</p>
          ) : null}
          <ul aria-label={t("SDD 任务")} className="mt-1 space-y-1">
            {ledgerTasks.map((task) => (
              <li key={task.id} className="flex items-start gap-2">
                <span
                  className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                    LEDGER_STATUS_DOT[task.status]
                  }`}
                />
                <span className="min-w-0 flex-1">
                  <span className="truncate">{task.title}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    {t(LEDGER_STATUS_LABEL[task.status])}
                    {task.review
                      ? ` · ${t("审查")}：${t(LEDGER_REVIEW_LABEL[task.review])}`
                      : ""}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </details>
  );
}
