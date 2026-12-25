import { useCallback, useEffect, useState } from "react";
import { Users } from "lucide-react";
import { useT } from "../../i18n";
import { useFeature } from "../../features";
import { useAppStore } from "../../state/store";
import {
  ROLE_LABEL_KEYS,
  deleteCustomTemplate,
  loadCollaborationRuns,
  loadTemplates,
  type CollaborationRun,
  type CollaborationStageStatus,
} from "../../collaboration";
import { CollaborationDialog } from "../CollaborationDialog";

const STATUS_KEYS: Record<CollaborationStageStatus, string> = {
  pending: "等待中",
  running: "执行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

function durationSeconds(startedAt?: number, finishedAt?: number): string {
  if (!startedAt || !finishedAt) return "—";
  return `${((finishedAt - startedAt) / 1000).toFixed(1)} s`;
}

/**
 * Collaboration template runs (R4-1 FR-006): stage status, duration, tokens and
 * an explicit button to open each stage thread. Templates are managed in the
 * collaboration dialog.
 */
export function CollaborationSettings() {
  const t = useT();
  const multiBackendEnabled = useFeature("MultiBackend");
  const openCollaborationStage = useAppStore(
    (state) => state.openCollaborationStage,
  );
  const cancelCollaboration = useAppStore((state) => state.cancelCollaboration);
  const [runs, setRuns] = useState<CollaborationRun[]>(() =>
    loadCollaborationRuns(),
  );
  const [templates, setTemplates] = useState(() => loadTemplates());
  const [dialogOpen, setDialogOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    setRuns(loadCollaborationRuns());
    setTemplates(loadTemplates());
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 1500);
    return () => window.clearInterval(timer);
  }, [refresh]);

  if (!multiBackendEnabled) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("开启多后端并发后可使用协作模板。")}
      </p>
    );
  }

  const activeRun = runs.some((run) =>
    run.stages.some((stage) => stage.status === "running"),
  );

  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <Users className="h-4 w-4 text-muted-foreground" />
            {t("协作模板")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              "计划 → 执行 → 审查三阶段协作：每阶段显式选择后端，阶段间产出以不可信引用传递，审批仍由你回答。",
            )}
          </p>
        </div>
        <div className="flex gap-2">
          {activeRun ? (
            <button
              type="button"
              onClick={() => cancelCollaboration?.()}
              className="rounded-md border border-border px-3 py-1.5 text-xs"
            >
              {t("取消当前协作")}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setDialogOpen(true)}
            className="rounded-md border border-primary/60 bg-primary/10 px-3 py-1.5 text-xs"
          >
            {t("新建协作")}
          </button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <div>
        <p className="text-xs font-medium">{t("自定义模板")}</p>
        {templates.filter((item) => !item.builtin).length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {t("暂无自定义模板")}
          </p>
        ) : (
          <ul className="mt-1 space-y-1">
            {templates
              .filter((item) => !item.builtin)
              .map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded border border-border px-2 py-1 text-xs"
                >
                  <span>
                    {item.name} · {item.stages.length} {t("阶段")}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      deleteCustomTemplate(item.id);
                      refresh();
                    }}
                    className="rounded border border-border px-1.5 py-0.5"
                  >
                    {t("删除")}
                  </button>
                </li>
              ))}
          </ul>
        )}
      </div>

      {runs.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("暂无协作记录")}</p>
      ) : (
        <ul className="space-y-2">
          {runs.map((run) => (
            <li key={run.id} className="rounded-md border border-border p-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium">
                  {run.templateName} ·{" "}
                  {Date.parse(run.createdAt)
                    ? new Date(run.createdAt).toLocaleString()
                    : run.createdAt}
                </p>
                <span className="text-[11px] text-muted-foreground">
                  {run.isolation === "worktree"
                    ? t("独立 worktree")
                    : t("共享工作区")}
                </span>
              </div>
              <ul className="mt-1 space-y-1 text-xs">
                {run.stages.map((stage, index) => (
                  <li
                    key={`${run.id}-${index}`}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <span className="w-16 text-muted-foreground">
                      {t(ROLE_LABEL_KEYS[stage.role])}
                    </span>
                    <span className="font-mono text-[11px]">
                      {stage.backendId}
                    </span>
                    <span
                      className={
                        stage.status === "failed"
                          ? "text-destructive"
                          : stage.status === "completed"
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-muted-foreground"
                      }
                    >
                      {t(STATUS_KEYS[stage.status])}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {durationSeconds(stage.startedAt, stage.finishedAt)}
                      {typeof stage.tokens === "number"
                        ? ` · ${stage.tokens} tokens`
                        : ""}
                    </span>
                    {stage.sessionId ? (
                      <button
                        type="button"
                        onClick={() => {
                          void openCollaborationStage?.(
                            stage.backendId,
                            stage.sessionId!,
                          ).catch((cause) =>
                            setError(
                              cause instanceof Error
                                ? cause.message
                                : String(cause),
                            ),
                          );
                        }}
                        className="rounded border border-border px-1.5 py-0.5 text-[11px]"
                      >
                        {t("打开线程")}
                      </button>
                    ) : null}
                    {stage.error ? (
                      <span
                        role="alert"
                        className="text-[11px] text-destructive"
                      >
                        {stage.error}
                      </span>
                    ) : null}
                    {stage.output ? (
                      <span className="block w-full truncate text-[11px] text-muted-foreground">
                        {stage.output}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}

      <CollaborationDialog
        open={dialogOpen}
        onClose={() => {
          setDialogOpen(false);
          refresh();
        }}
      />
    </div>
  );
}
