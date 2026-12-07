import type { SubagentProgress, TranscriptItem } from "./acp/transcript";

export interface SubagentRun {
  itemId: string;
  toolCallId: string;
  title: string;
  status: string;
  progress: SubagentProgress;
}

export interface SubagentTotals {
  total: number;
  completed: number;
  failed: number;
  running: number;
}

export function subagentRuns(items: TranscriptItem[]): SubagentRun[] {
  return items.flatMap((item) =>
    item.kind === "tool" && item.subagent
      ? [
          {
            itemId: item.id,
            toolCallId: item.toolCallId,
            title: item.title,
            status: item.status,
            progress: item.subagent,
          },
        ]
      : [],
  );
}

export function subagentTotals(runs: SubagentRun[]): SubagentTotals {
  return runs.reduce(
    (totals, run) => ({
      total: totals.total + run.progress.total,
      completed: totals.completed + run.progress.completed,
      failed: totals.failed + run.progress.failed,
      running: totals.running + (run.progress.running ?? 0),
    }),
    { total: 0, completed: 0, failed: 0, running: 0 },
  );
}
