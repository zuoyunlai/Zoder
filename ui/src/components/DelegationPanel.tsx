import { useEffect, useState } from "react";
import { useT } from "../i18n";
import {
  askThreadName,
  buildLineage,
  cascadeStopOrder,
  resolveGateFirstWin,
  type DelegationAsk,
  type DelegationDispatch,
  type DelegationGate,
  type DelegationTask,
  type DelegationThreadNode,
} from "../delegation";

export interface DelegationPanelProps {
  rootThreadId: string;
  threads: DelegationThreadNode[];
  tasks: DelegationTask[];
  dispatches: DelegationDispatch[];
  asks: DelegationAsk[];
  gates: DelegationGate[];
  onStopCascade?: (threadIds: string[]) => void;
  onOpenThread?: (threadId: string) => void;
  onAnswerGate?: (gate: DelegationGate) => void;
  onAnswerAsk?: (ask: DelegationAsk, answer: string) => void;
}

/**
 * Lineage, task/dispatch status, pending asks and decision gates for one
 * parent thread (P3 T043). Child threads are shown read-only in the lineage;
 * stopping the parent cascades to delegated children.
 */
export function DelegationPanel({
  rootThreadId,
  threads,
  tasks,
  dispatches,
  asks,
  gates: initialGates,
  onStopCascade,
  onOpenThread,
  onAnswerGate,
  onAnswerAsk,
}: DelegationPanelProps) {
  const t = useT();
  const [gates, setGates] = useState(initialGates);
  const [askAnswers, setAskAnswers] = useState<Record<string, string>>({});
  const [conflict, setConflict] = useState<string | null>(null);
  useEffect(() => {
    setGates(initialGates);
  }, [initialGates]);
  const rows = buildLineage(threads, tasks, dispatches, rootThreadId);
  return (
    <section className="space-y-3 rounded-md border border-border p-3 text-xs">
      <h3 className="text-sm font-medium">{t("委派与血缘")}</h3>
      <ul className="space-y-1">
        {rows.map((row) => (
          <li
            key={row.thread.threadId}
            style={{ paddingLeft: `${row.depth * 12}px` }}
            className="flex flex-wrap items-center gap-2"
          >
            {onOpenThread ? (
              <button
                type="button"
                onClick={() => onOpenThread(row.thread.threadId)}
                className="font-medium underline-offset-2 hover:underline"
              >
                {row.thread.title}
              </button>
            ) : (
              <span className="font-medium">{row.thread.title}</span>
            )}
            <span className="rounded border border-border px-1 text-[10px]">
              {row.thread.backendId}
            </span>
            {row.readOnly ? (
              <span className="text-[10px] text-muted-foreground">{t("子线程（只读）")}</span>
            ) : null}
            {row.task ? (
              <span className="text-muted-foreground">
                {t("任务")}：{row.task.status}
                {row.task.blockedReason
                  ? `（${row.task.blockedReason}）`
                  : row.task.failureReason
                    ? `（${row.task.failureReason}）`
                    : ""}
              </span>
            ) : null}
            {row.dispatch ? (
              <span className="text-muted-foreground">
                {t("尝试")} #{row.dispatch.attempt}
                {row.dispatch.outcome ? ` · ${row.dispatch.outcome}` : ""}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => onStopCascade?.(cascadeStopOrder(threads, rootThreadId))}
        className="rounded border border-border px-2 py-0.5 disabled:opacity-50"
      >
        {t("停止父线程并级联停止子线程")}
      </button>

      {asks.filter((ask) => !ask.answer).length > 0 ? (
        <div className="space-y-1">
          <h4 className="font-medium">{t("待答问题")}</h4>
          {asks
            .filter((ask) => !ask.answer)
            .map((ask) => (
              <div key={ask.messageId} className="rounded border border-border p-2">
                <p className="text-muted-foreground">
                  {t("来自子线程：{name}").replace("{name}", askThreadName(ask, threads))}
                </p>
                <p>{ask.body}</p>
                {onAnswerAsk ? (
                  <div className="mt-1 flex gap-1">
                    <input
                      type="text"
                      aria-label={t("回答子线程问题")}
                      value={askAnswers[ask.messageId] ?? ""}
                      onChange={(event) =>
                        setAskAnswers((current) => ({
                          ...current,
                          [ask.messageId]: event.target.value,
                        }))
                      }
                      className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-0.5"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const answer = (askAnswers[ask.messageId] ?? "").trim();
                        if (!answer) return;
                        onAnswerAsk(ask, answer);
                      }}
                      className="rounded border border-border px-2 py-0.5"
                    >
                      {t("提交回答")}
                    </button>
                  </div>
                ) : null}
              </div>
            ))}
        </div>
      ) : null}

      {gates.length > 0 ? (
        <div className="space-y-1">
          <h4 className="font-medium">{t("决策门")}</h4>
          {conflict ? (
            <p role="alert" className="text-destructive">
              {conflict}
            </p>
          ) : null}
          {gates.map((gate) => (
            <div key={gate.gateId} className="space-y-1 rounded border border-border p-2">
              <p>{gate.question}</p>
              {gate.resolution ? (
                <p className="text-muted-foreground">
                  {t("已决定：{answer}") .replace("{answer}", gate.resolution)}
                </p>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {gate.options.map((option) => (
                    <button
                      key={option}
                      type="button"
                      onClick={() => {
                        const result = resolveGateFirstWin(gate, option, "user");
                        if (!result.ok) {
                          setConflict(
                            result.code === "answer_conflict"
                              ? t("answer_conflict：已有不同决议")
                              : t("无效决议"),
                          );
                          return;
                        }
                        setConflict(null);
                        setGates((current) =>
                          current.map((item) =>
                            item.gateId === gate.gateId ? result.gate : item,
                          ),
                        );
                        onAnswerGate?.(result.gate);
                      }}
                      className="rounded border border-border px-2 py-0.5"
                    >
                      {option}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
