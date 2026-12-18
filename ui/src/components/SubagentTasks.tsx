import type { SubagentProgress } from "../acp/transcript";
import { useT } from "../i18n";
import { SubagentTaskRow } from "./SubagentTaskRow";

export function SubagentTasks({ progress }: { progress: SubagentProgress }) {
  const t = useT();
  const done = progress.completed + progress.failed;
  const percent =
    progress.total > 0
      ? Math.min(100, Math.round((done / progress.total) * 100))
      : 0;

  return (
    <div className="border-t border-border px-3 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{t("子代理任务")}</span>
        <span className="text-muted-foreground">
          {progress.state === "complete" && progress.successRate !== undefined
            ? t("成功率 {rate}%", {
                rate: Math.round(progress.successRate),
              })
            : t("{done}/{total} 完成", {
                done,
                total: progress.total,
              })}
        </span>
      </div>
      <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-muted">
        <span
          className={`block h-full rounded-full ${
            progress.failed > 0 ? "bg-amber-500" : "bg-emerald-500"
          }`}
          style={{ width: `${percent}%` }}
        />
      </span>
      <ul
        aria-label={t("子代理任务")}
        className="mt-2 space-y-1 border-l border-border pl-2"
      >
        {progress.tasks.map((task) => (
          <SubagentTaskRow key={task.id || task.name} task={task} />
        ))}
      </ul>
    </div>
  );
}
