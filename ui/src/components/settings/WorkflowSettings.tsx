import { useEffect, useRef, useState } from "react";
import { errorText as errorMessage } from "../../errors";
import { Check, ClipboardCopy, Pause, Play, Plus, RefreshCw, Send, Trash2, X } from "lucide-react";
import { useT } from "../../i18n";
import { useAppStore } from "../../state/store";
import {
  advanceRun,
  cancelRun,
  currentStep,
  interpolate,
  pauseRun,
  parseWorkflow,
  requiredInputs,
  resumeRun,
  startRun,
  stepText,
  type WorkflowDefinition,
  type WorkflowRun,
} from "../../workflows";
import {
  clearRunsFor,
  hydrateWorkflowRuns,
  latestRun,
  loadWorkflows,
  removeWorkflow,
  saveRun,
  saveWorkflow,
} from "../../workflowStore";

const STATUS_LABELS = {
  running: "运行中",
  paused: "已暂停",
  completed: "已完成",
  cancelled: "已取消",
} as const;

const TYPE_LABELS = {
  prompt: "提示词",
  command: "命令",
  gate: "审批",
} as const;

export function WorkflowSettings() {
  const t = useT();
  const send = useAppStore((state) => state.send);
  const status = useAppStore((state) => state.status);
  const currentId = useAppStore((state) => state.currentId);
  const backendId = useAppStore((state) => state.backendStatus?.activeId);
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>(() =>
    loadWorkflows(),
  );
  const [selectedId, setSelectedId] = useState<string>(() => {
    const initial = loadWorkflows();
    return initial[0]?.id ?? "";
  });
  const [source, setSource] = useState("");
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [run, setRun] = useState<WorkflowRun | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [autoPhase, setAutoPhase] = useState<"waiting" | "streaming" | null>(
    null,
  );
  const [autoTarget, setAutoTarget] = useState<{
    sessionId: string;
    backendId?: string;
  } | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [autoRun, setAutoRun] = useState(false);
  const firstSelection = useRef(true);

  const workflow = workflows.find((item) => item.id === selectedId) ?? null;

  useEffect(() => {
    void hydrateWorkflowRuns().then(() => {
      const latest = workflow ? latestRun(workflow.id) : undefined;
      setRun(latest ?? null);
      setInputs(latest?.inputs ?? {});
      setHydrated(true);
    });
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    if (firstSelection.current) {
      firstSelection.current = false;
      return;
    }
    setRun(workflow ? (latestRun(workflow.id) ?? null) : null);
    setInputs(workflow ? (latestRun(workflow.id)?.inputs ?? {}) : {});
  }, [selectedId, hydrated]);

  function refreshSelection(id: string) {
    setSelectedId(id);
    setMessage(null);
    setError(null);
  }

  function importWorkflow() {
    setError(null);
    setMessage(null);
    try {
      const parsed = parseWorkflow(source);
      saveWorkflow(parsed);
      setWorkflows(loadWorkflows());
      setRun(latestRun(parsed.id) ?? null);
      setInputs(latestRun(parsed.id)?.inputs ?? {});
      refreshSelection(parsed.id);
      setSource("");
      setMessage(t("工作流已保存"));
    } catch (parseError) {
      setError(errorMessage(parseError));
    }
  }

  function start() {
    if (!workflow || !hydrated) return;
    setError(null);
    setMessage(null);
    try {
      const next = startRun(workflow, inputs);
      saveRun(next);
      setRun(next);
      setAutoRun(false);
    } catch (startError) {
      setError(errorMessage(startError));
    }
  }

  function apply(next: WorkflowRun) {
    saveRun(next);
    setRun(next);
  }

  function advance(decision?: "approve" | "reject") {
    if (!workflow || !run) return;
    setError(null);
    try {
      apply(advanceRun(workflow, run, decision));
    } catch (advanceError) {
      setError(errorMessage(advanceError));
    }
  }

  function runInChat(auto = false) {
    if (!workflow || !run) return;
    if (!currentStep(workflow, run)) return;
    if (!currentId) {
      setError(t("请先打开一个会话"));
      return;
    }
    if (status === "streaming") {
      setError(t("当前会话仍在运行"));
      return;
    }
    setError(null);
    setMessage(t("已发送到当前会话"));
    setAutoRun(auto);
    setAutoTarget({ sessionId: currentId, backendId });
    setAutoPhase("waiting");
    void send(stepText(workflow, run)).catch((sendError) => {
      setAutoPhase(null);
      setAutoTarget(null);
      setAutoRun(false);
      setError(errorMessage(sendError));
    });
  }

  useEffect(() => {
    if (autoPhase !== "waiting") return;
    const timer = setTimeout(() => {
      setAutoPhase(null);
      setAutoTarget(null);
      setAutoRun(false);
      setError(t("发送步骤超时，工作流已暂停"));
      if (run) apply(pauseRun(run));
    }, 10000);
    return () => clearTimeout(timer);
  }, [autoPhase, run]);

  useEffect(() => {
    if (!autoPhase) return;
    const stillSameTarget =
      autoTarget !== null &&
      autoTarget.sessionId === currentId &&
      autoTarget.backendId === backendId;
    if (!stillSameTarget) {
      setAutoPhase(null);
      setAutoTarget(null);
      setAutoRun(false);
      setError(t("会话已切换，工作流已暂停"));
      if (run) apply(pauseRun(run));
      return;
    }
    if (autoPhase === "waiting") {
      if (status === "streaming") {
        setAutoPhase("streaming");
      } else if (status === "error" || status === "connecting") {
        setAutoPhase(null);
        setAutoTarget(null);
        setAutoRun(false);
        setError(t("自动执行失败，工作流已暂停"));
        if (run) apply(pauseRun(run));
      }
      return;
    }
    if (status === "streaming") return;
    if (status !== "ready") {
      setAutoPhase(null);
      setAutoTarget(null);
      setAutoRun(false);
      setError(t("本轮未正常完成，工作流已暂停"));
      if (run) apply(pauseRun(run));
      return;
    }
    setAutoPhase(null);
    if (!workflow || !run) {
      setAutoRun(false);
      setAutoTarget(null);
      return;
    }
    let next: WorkflowRun;
    try {
      next = advanceRun(workflow, run);
      apply(next);
    } catch (advanceError) {
      setAutoRun(false);
      setAutoTarget(null);
      setError(errorMessage(advanceError));
      return;
    }
    if (autoRun && next.status === "running") {
      const nextStep = workflow.steps[next.stepIndex];
      if (nextStep && nextStep.type !== "gate" && currentId) {
        setAutoPhase("waiting");
        void send(interpolate(nextStep.text, next.inputs)).catch(
          (sendError) => {
            setAutoPhase(null);
            setAutoTarget(null);
            setAutoRun(false);
            setError(errorMessage(sendError));
          },
        );
        return;
      }
    }
    setAutoRun(false);
  }, [autoPhase, autoRun, autoTarget, backendId, currentId, status, workflow, run]);

  async function copyStep() {
    if (!workflow || !run) return;
    try {
      await navigator.clipboard.writeText(stepText(workflow, run));
      setMessage(t("已复制当前步骤"));
    } catch (copyError) {
      setError(errorMessage(copyError));
    }
  }

  function remove(id: string) {
    if (!window.confirm(t("删除工作流“{name}”？", { name: id }))) return;
    removeWorkflow(id);
    clearRunsFor(id);
    const next = loadWorkflows();
    setWorkflows(next);
    setSelectedId(next[0]?.id ?? "");
    setRun(null);
  }

  function resetRuns() {
    if (!workflow) return;
    clearRunsFor(workflow.id);
    setRun(null);
  }

  const step = workflow && run ? currentStep(workflow, run) : null;
  const progress =
    workflow && run
      ? `${Math.min(run.stepIndex + 1, workflow.steps.length)}/${workflow.steps.length}`
      : "";

  return (
    <div className="space-y-4">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <RefreshCw className="h-4 w-4 text-muted-foreground" />
          {t("工作流")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            "工作流把长任务拆成 prompt、command 和 gate 步骤；步骤内容会复制到输入框，由你确认后执行。",
          )}
        </p>
      </div>

      <div className="space-y-2 rounded-md border border-border p-3">
        <p className="text-sm font-medium">{t("导入工作流")}</p>
        <textarea
          aria-label={t("工作流内容")}
          value={source}
          onChange={(event) => setSource(event.target.value)}
          rows={7}
          placeholder={`id: review\ntitle: 代码审查\ninputs:\n  path: string\nsteps:\n  - id: read\n    type: prompt\n    text: 审查 {{ inputs.path }}`}
          className="w-full resize-y rounded-md border border-input bg-background p-2 font-mono text-xs"
        />
        <button
          type="button"
          onClick={importWorkflow}
          disabled={!source.trim()}
          className="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
        >
          <Plus className="h-4 w-4" />
          {t("保存工作流")}
        </button>
      </div>

      {workflows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("还没有工作流。")}</p>
      ) : (
        <div className="space-y-2">
          <label className="block text-sm">
            <span>{t("选择工作流")}</span>
            <select
              aria-label={t("选择工作流")}
              value={selectedId}
              onChange={(event) => refreshSelection(event.target.value)}
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            >
              {workflows.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </select>
          </label>

          {workflow ? (
            <div className="rounded-md border border-border p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{workflow.title}</span>
                <button
                  type="button"
                  aria-label={t("删除工作流 {name}", { name: workflow.title })}
                  onClick={() => remove(workflow.id)}
                  className="rounded p-1 text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              {workflow.description ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  {workflow.description}
                </p>
              ) : null}

              <div className="mt-2 space-y-2">
                {requiredInputs(workflow).map((key) => (
                  <label key={key} className="block text-xs">
                    <span>{key}</span>
                    <input
                      aria-label={t("工作流输入 {name}", { name: key })}
                      value={inputs[key] ?? ""}
                      onChange={(event) =>
                        setInputs({ ...inputs, [key]: event.target.value })
                      }
                      className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
                    />
                  </label>
                ))}
              </div>

              {run ? (
                <div className="mt-3 space-y-2">
                  <p className="text-xs text-muted-foreground">
                    {t("状态：{status} · 步骤 {progress}", {
                      status: t(STATUS_LABELS[run.status]),
                      progress,
                    })}
                  </p>
                  {step && run.status !== "completed" && run.status !== "cancelled" ? (
                    <>
                      <p className="text-xs font-medium">
                        {step.title ?? step.id} · {t(TYPE_LABELS[step.type])}
                      </p>
                      <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs">
                        {stepText(workflow, run)}
                      </pre>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void copyStep()}
                          className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
                        >
                          <ClipboardCopy className="h-3.5 w-3.5" />
                          {t("复制步骤")}
                        </button>
                        {step.type === "gate" ? (
                          <>
                            <button
                              type="button"
                              onClick={() => advance("approve")}
                              className="flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-xs text-primary-foreground"
                            >
                              <Check className="h-3.5 w-3.5" />
                              {t("批准")}
                            </button>
                            <button
                              type="button"
                              onClick={() => advance("reject")}
                              className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
                            >
                              <X className="h-3.5 w-3.5" />
                              {t("拒绝")}
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => runInChat()}
                              className="flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-xs text-primary-foreground"
                            >
                              <Send className="h-3.5 w-3.5" />
                              {t("在聊天中执行")}
                            </button>
                            <button
                              type="button"
                              onClick={() => runInChat(true)}
                              className="rounded-md border border-border px-2 py-1 text-xs"
                            >
                              {t("自动运行到审批")}
                            </button>
                            <button
                              type="button"
                              onClick={() => advance()}
                              className="rounded-md border border-border px-2 py-1 text-xs"
                            >
                              {t("完成此步")}
                            </button>
                          </>
                        )}
                        {run.status === "running" ? (
                          <button
                            type="button"
                            onClick={() => {
                              setAutoPhase(null);
                              setAutoTarget(null);
                              setAutoRun(false);
                              apply(pauseRun(run));
                            }}
                            className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
                          >
                            <Pause className="h-3.5 w-3.5" />
                            {t("暂停")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => apply(resumeRun(run))}
                            className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"
                          >
                            <Play className="h-3.5 w-3.5" />
                            {t("继续")}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setAutoPhase(null);
                            setAutoTarget(null);
                            setAutoRun(false);
                            apply(cancelRun(run));
                          }}
                          className="rounded-md border border-border px-2 py-1 text-xs"
                        >
                          {t("取消")}
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="flex items-center gap-2">
                      <p className="text-xs text-muted-foreground">
                        {t("本次运行已结束。")}
                      </p>
                      <button
                        type="button"
                        onClick={resetRuns}
                        className="rounded-md border border-border px-2 py-1 text-xs"
                      >
                        {t("清除运行记录")}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={start}
                  disabled={!hydrated}
                  className="mt-2 rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
                >
                  {t("开始运行")}
                </button>
              )}
            </div>
          ) : null}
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
