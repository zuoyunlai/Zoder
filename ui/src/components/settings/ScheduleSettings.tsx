import { useEffect, useState } from "react";
import { CalendarClock, History, Pause, Pencil, Play, Plus, Trash2 } from "lucide-react";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import { useCapability } from "../../backendCapabilities";
import { useAppStore } from "../../state/store";
import { useT } from "../../i18n";
import { errorMessage } from "../../errors";
import { describeCron, scheduleNameError, type ScheduledJob } from "../../schedules";
import { UnsupportedNotice } from "../UnsupportedNotice";

const CRON_PRESETS = [
  { label: "每小时", cron: "0 * * * *" },
  { label: "每天 9:00", cron: "0 9 * * *" },
  { label: "每周一 9:00", cron: "0 9 * * 1" },
];

interface Draft {
  id: string;
  prompt: string;
  cron: string;
}

function emptyDraft(): Draft {
  return { id: "", prompt: "", cron: "0 9 * * *" };
}

function formatTime(value?: string | null, never = "从未运行"): string {
  if (!value) return never;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ScheduleSettings({
  onOpenSession,
}: {
  onOpenSession?: (sessionId: string) => void;
}) {
  const t = useT();
  const listSchedules = useAppStore((state) => state.listSchedules);
  const createSchedule = useAppStore((state) => state.createSchedule);
  const updateSchedule = useAppStore((state) => state.updateSchedule);
  const deleteSchedule = useAppStore((state) => state.deleteSchedule);
  const pauseSchedule = useAppStore((state) => state.pauseSchedule);
  const unpauseSchedule = useAppStore((state) => state.unpauseSchedule);
  const runScheduleNow = useAppStore((state) => state.runScheduleNow);
  const listScheduleSessions = useAppStore(
    (state) => state.listScheduleSessions,
  );
  const disabled = useCapability("schedules") === "off";

  const [jobs, setJobs] = useState<ScheduledJob[]>([]);
  const [runSessions, setRunSessions] = useState<
    Record<string, SessionInfo[]>
  >({});
  const [loadingRuns, setLoadingRuns] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; cron: string } | null>(
    null,
  );
  const [savingCron, setSavingCron] = useState(false);
  const [query, setQuery] = useState("");

  async function refresh() {
    setLoading(true);
    try {
      setJobs(await listSchedules());
      setError(null);
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (disabled) return;
    void refresh();
  }, [disabled]);

  async function create() {
    const id = draft.id.trim();
    const prompt = draft.prompt.trim();
    const cron = draft.cron.trim();
    if (!id || !prompt || !cron) {
      setError(t("任务名称、提示词和执行频率不能为空"));
      return;
    }
    const nameIssue = scheduleNameError(id);
    if (nameIssue) {
      setError(t(nameIssue));
      return;
    }
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await createSchedule({ id, prompt, cron });
      setDraft(emptyDraft());
      setMessage(t("已创建定时任务“{name}”", { name: id }));
      await refresh();
    } catch (createError) {
      setError(errorMessage(createError));
    } finally {
      setSaving(false);
    }
  }

  async function saveCron(job: ScheduledJob) {
    if (editing?.id !== job.id) return;
    const cron = editing.cron.trim();
    if (!cron) {
      setError(t("执行频率不能为空"));
      return;
    }
    setSavingCron(true);
    setError(null);
    setMessage(null);
    try {
      await updateSchedule(job.id, cron);
      setEditing(null);
      setMessage(t("已更新定时任务“{name}”的执行频率", { name: job.id }));
      await refresh();
    } catch (updateError) {
      setError(errorMessage(updateError));
    } finally {
      setSavingCron(false);
    }
  }

  async function togglePause(job: ScheduledJob) {
    setError(null);
    try {
      if (job.paused) {
        await unpauseSchedule(job.id);
      } else {
        await pauseSchedule(job.id);
      }
      await refresh();
    } catch (pauseError) {
      setError(errorMessage(pauseError));
    }
  }

  async function toggleRuns(job: ScheduledJob) {
    if (runSessions[job.id]) {
      setRunSessions((previous) => {
        const next = { ...previous };
        delete next[job.id];
        return next;
      });
      return;
    }
    setLoadingRuns(job.id);
    setError(null);
    try {
      const sessions = await listScheduleSessions(job.id, 5);
      setRunSessions((previous) => ({ ...previous, [job.id]: sessions }));
    } catch (runError) {
      setError(errorMessage(runError));
    } finally {
      setLoadingRuns(null);
    }
  }

  async function remove(job: ScheduledJob) {
    if (!window.confirm(t("删除定时任务“{name}”？", { name: job.id }))) return;
    setError(null);
    try {
      await deleteSchedule(job.id);
      setMessage(t("已删除定时任务“{name}”", { name: job.id }));
      await refresh();
    } catch (deleteError) {
      setError(errorMessage(deleteError));
    }
  }

  async function runNow(job: ScheduledJob) {
    setRunId(job.id);
    setError(null);
    setMessage(null);
    try {
      const result = await runScheduleNow(job.id);
      setMessage(
        result.status === "cancelled"
          ? t("“{name}”本次运行已取消", { name: job.id })
          : t("“{name}”已运行完成", { name: job.id }),
      );
      await refresh();
    } catch (runError) {
      setError(errorMessage(runError));
    } finally {
      setRunId(null);
    }
  }

  const filtered = jobs.filter((job) => {
    const needle = query.trim().toLowerCase();
    return !needle || job.id.toLowerCase().includes(needle);
  });

  if (disabled) {
    return (
      <div className="space-y-5">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <CalendarClock className="h-4 w-4 text-muted-foreground" />
            {t("定时计划")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("按 CRON 表达式定时执行提示词；任务在应用启动期间由 goose（内置）调度。")}
          </p>
        </div>
        <UnsupportedNotice capability="schedules" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <CalendarClock className="h-4 w-4 text-muted-foreground" />
          {t("定时计划")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("按 CRON 表达式定时执行提示词；任务在应用启动期间由 goose（内置）调度。")}
        </p>
      </div>

      <div className="space-y-3 rounded-md border border-border p-3">
        <p className="text-sm font-medium">{t("新建定时任务")}</p>
        <label className="block text-sm">
          <span>{t("任务名称")}</span>
          <input
            aria-label={t("任务名称")}
            value={draft.id}
            onChange={(event) =>
              setDraft((previous) => ({ ...previous, id: event.target.value }))
            }
            placeholder={t("例如 每日代码巡检")}
            className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>
        <label className="block text-sm">
          <span>{t("提示词")}</span>
          <textarea
            aria-label={t("任务提示词")}
            value={draft.prompt}
            onChange={(event) =>
              setDraft((previous) => ({
                ...previous,
                prompt: event.target.value,
              }))
            }
            rows={3}
            placeholder={t("每次运行时发送给智能体的指令")}
            className="mt-1 w-full resize-y rounded-md border border-input bg-background p-2 text-sm"
          />
        </label>
        <div>
          <label className="block text-sm">
            <span>{t("执行频率（CRON）")}</span>
            <input
              aria-label={t("执行频率")}
              value={draft.cron}
              onChange={(event) =>
                setDraft((previous) => ({ ...previous, cron: event.target.value }))
              }
              placeholder="0 9 * * *"
              className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-sm"
            />
          </label>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {CRON_PRESETS.map((preset) => (
              <button
                key={preset.cron}
                type="button"
                onClick={() =>
                  setDraft((previous) => ({ ...previous, cron: preset.cron }))
                }
                className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground"
              >
                {t(preset.label)}
              </button>
            ))}
          </div>
        </div>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => void create()}
            disabled={saving}
            className="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {t("创建定时任务")}
          </button>
        </div>
      </div>

      {loading ? (
        <p className="text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : jobs.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("还没有定时任务。")}</p>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label={t("搜索定时任务")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("搜索任务名称")}
              className="min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-1.5 text-xs"
            />
            <span className="text-xs text-muted-foreground">
              {t("{count} 个任务", { count: filtered.length })}
            </span>
          </div>
          {filtered.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
              {t("没有匹配的定时任务")}
            </p>
          ) : (
            <ul className="space-y-2">
              {filtered.map((job) => {
                const description = describeCron(job.cron, t);
                return (
                <li
                  key={job.id}
                  className="rounded-lg border border-border bg-background/60 px-3 py-2.5"
                >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium">{job.id}</span>
                  <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                    {job.cron}
                  </code>
                  {job.paused ? (
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                      {t("已暂停")}
                    </span>
                  ) : null}
                  {job.currentlyRunning ? (
                    <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-700 dark:text-sky-300">
                      {t("运行中")}
                    </span>
                  ) : null}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={t("修改频率 {name}", { name: job.id })}
                    title={t("修改频率")}
                    onClick={() =>
                      setEditing((previous) =>
                        previous?.id === job.id
                          ? null
                          : { id: job.id, cron: job.cron },
                      )
                    }
                    className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
                  >
                    <Pencil className="h-3 w-3" />
                    {t("修改频率")}
                  </button>
                  <button
                    type="button"
                    aria-label={t("立即运行 {name}", { name: job.id })}
                    title={t("立即运行")}
                    onClick={() => void runNow(job)}
                    disabled={runId === job.id || job.currentlyRunning}
                    className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs disabled:opacity-50"
                  >
                    <Play className="h-3 w-3" />
                    {runId === job.id ? t("运行中…") : t("立即运行")}
                  </button>
                  <button
                    type="button"
                    aria-label={t("{action} {name}", {
                      action: job.paused ? t("恢复") : t("暂停"),
                      name: job.id,
                    })}
                    title={job.paused ? t("恢复") : t("暂停")}
                    onClick={() => void togglePause(job)}
                    className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
                  >
                    {job.paused ? (
                      <Play className="h-3 w-3" />
                    ) : (
                      <Pause className="h-3 w-3" />
                    )}
                    {job.paused ? t("恢复") : t("暂停")}
                  </button>
                  <button
                    type="button"
                    aria-label={t("删除 {name}", { name: job.id })}
                    title={t("删除")}
                    onClick={() => void remove(job)}
                    className="rounded-md border border-border px-2 py-1 text-xs text-destructive"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </span>
              </div>
              {description ? (
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {description}
                </p>
              ) : null}
              {editing?.id === job.id ? (
                <div className="mt-2 space-y-2 rounded-md border border-border p-2">
                  <input
                    aria-label={t("新的 CRON 表达式")}
                    value={editing.cron}
                    onChange={(event) =>
                      setEditing((previous) =>
                        previous
                          ? { ...previous, cron: event.target.value }
                          : previous,
                      )
                    }
                    className="w-full rounded-md border border-input bg-background p-2 font-mono text-sm"
                  />
                  <div className="flex flex-wrap items-center gap-1.5">
                    {CRON_PRESETS.map((preset) => (
                      <button
                        key={preset.cron}
                        type="button"
                        onClick={() =>
                          setEditing((previous) =>
                            previous
                              ? { ...previous, cron: preset.cron }
                              : previous,
                          )
                        }
                        className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                      >
                        {t(preset.label)}
                      </button>
                    ))}
                    <span className="flex-1" />
                    <button
                      type="button"
                      aria-label={t("保存频率 {name}", { name: job.id })}
                      onClick={() => void saveCron(job)}
                      disabled={savingCron}
                      className="rounded-md bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50"
                    >
                      {t("保存")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditing(null)}
                      className="rounded-md border border-border px-2 py-1 text-xs"
                    >
                      {t("取消")}
                    </button>
                  </div>
                </div>
              ) : null}
              <p className="mt-1 text-xs text-muted-foreground">
                {t("上次运行：{time}", {
                  time: formatTime(job.lastRun, t("从未运行")),
                })}
              </p>
              <button
                type="button"
                aria-label={t("运行记录 {name}", { name: job.id })}
                onClick={() => void toggleRuns(job)}
                className="mt-1 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <History className="h-3 w-3" />
                {loadingRuns === job.id ? t("加载中…") : t("运行记录")}
              </button>
              {runSessions[job.id] ? (
                runSessions[job.id].length === 0 ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("还没有运行记录。")}
                  </p>
                ) : (
                  <ul className="mt-1 space-y-1">
                    {runSessions[job.id].map((run) => (
                      <li key={run.sessionId}>
                        <button
                          type="button"
                          onClick={() => onOpenSession?.(run.sessionId)}
                          className="flex w-full items-center justify-between gap-2 rounded px-1 py-0.5 text-left text-xs hover:bg-accent"
                        >
                          <span className="truncate">
                            {run.title ?? run.sessionId}
                          </span>
                          <span className="shrink-0 text-muted-foreground">
                            {formatTime(run.updatedAt)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )
              ) : null}
                </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="text-sm text-muted-foreground">{message}</p>
      ) : null}
    </div>
  );
}
