import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../i18n";
import {
  ledgerTotals,
  parseLedger,
  type Ledger,
  type LedgerReview,
  type LedgerTask,
  type LedgerTaskStatus,
} from "../ledger";

export const LEDGER_PATH = ".zoder/sdd/ledger.json";

const STATUS_LABEL: Record<LedgerTaskStatus, string> = {
  pending: "等待中",
  in_progress: "执行中",
  done: "已完成",
  blocked: "阻塞",
};

const STATUS_DOT: Record<LedgerTaskStatus, string> = {
  pending: "bg-muted-foreground/40",
  in_progress: "bg-sky-500 animate-pulse",
  done: "bg-emerald-500",
  blocked: "bg-destructive",
};

const REVIEW_LABEL: Record<LedgerReview, string> = {
  pending: "待审查",
  clean: "通过",
  issues: "有问题",
};

function TaskReview({
  workspace,
  task,
}: {
  workspace: string;
  task: LedgerTask;
}) {
  const t = useT();
  const [result, setResult] = useState<{
    path: string;
    truncated: boolean;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const generate = () => {
    setBusy(true);
    setError(null);
    invoke<{ path: string; bytes: number; truncated: boolean }>(
      "write_review_package",
      {
        workspace,
        taskId: task.id,
        base: task.base,
        head: task.head,
      },
    )
      .then((value) =>
        setResult({ path: value.path, truncated: value.truncated }),
      )
      .catch(() => setError(t("生成审查包失败")))
      .finally(() => setBusy(false));
  };

  return (
    <span className="mt-1 block">
      <button
        type="button"
        onClick={generate}
        disabled={busy}
        className="text-[11px] text-muted-foreground hover:underline disabled:opacity-50"
      >
        {t("生成审查包")}
      </button>
      {error ? (
        <span role="alert" className="block text-[11px] text-destructive">
          {error}
        </span>
      ) : null}
      {result ? (
        <span className="block text-[11px] text-muted-foreground">
          {t("审查包已生成")} ·{" "}
          <span className="font-mono">{result.path}</span>
          {result.truncated ? (
            <> · {t("审查包已截断（超过 256 KiB）")}</>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

export interface TaskLedgerProps {
  workspace: string | null;
  revision?: number;
}

function TaskBrief({ workspace, path }: { workspace: string; path: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (text !== null) return;
    setError(null);
    invoke<string>("read_workspace_file", { workspace, relative: path })
      .then(setText)
      .catch(() => setError(t("读取简报失败")));
  };

  return (
    <span className="mt-1 block">
      <button
        type="button"
        onClick={toggle}
        className="text-[11px] text-muted-foreground hover:underline"
      >
        {open ? t("收起简报") : t("查看简报")}
      </button>
      {open && error ? (
        <span role="alert" className="block text-[11px] text-destructive">
          {error}
        </span>
      ) : null}
      {open && text !== null ? (
        <pre className="mt-1 max-h-40 overflow-auto rounded bg-muted/50 p-1.5 font-mono text-[11px] whitespace-pre-wrap">
          {text}
        </pre>
      ) : null}
    </span>
  );
}

export function TaskLedger({ workspace, revision = 0 }: TaskLedgerProps) {
  const t = useT();
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    if (!workspace) {
      setLedger(null);
      return;
    }
    invoke<string>("read_workspace_file", {
      workspace,
      relative: LEDGER_PATH,
    })
      .then((text) => {
        if (cancelled) return;
        const parsed = parseLedger(text);
        setLedger(parsed);
        if (!parsed) setError(t("账本格式无法解析"));
      })
      .catch((loadError) => {
        if (cancelled) return;
        setLedger(null);
        const message =
          loadError instanceof Error ? loadError.message : String(loadError);
        if (!/not found|no such file|不存在/i.test(message)) {
          setError(message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, revision]);

  if (error && !ledger) {
    return (
      <p role="alert" className="mx-auto w-full text-xs text-destructive">
        {error}
      </p>
    );
  }
  if (!ledger || ledger.tasks.length === 0) return null;

  const totals = ledgerTotals(ledger.tasks);
  const expanded = totals.inProgress > 0 || totals.blocked > 0;

  return (
    <details
      className="mx-auto w-full rounded-md border border-border bg-card text-xs"
      open={expanded ? true : undefined}
    >
      <summary className="cursor-pointer px-3 py-2 font-medium">
        {t("任务账本")}
        {ledger.plan ? ` · ${ledger.plan}` : ""} ·{" "}
        {t("{done}/{total} 完成", {
          done: totals.done,
          total: totals.total,
        })}
        {totals.blocked > 0 ? (
          <span className="ml-2 text-destructive">
            {t("{count} 个阻塞", { count: totals.blocked })}
          </span>
        ) : null}
      </summary>
      <ul
        aria-label={t("任务账本")}
        className="space-y-2 border-t border-border px-3 py-2"
      >
        {ledger.tasks.map((task) => (
          <li key={task.id} className="flex items-start gap-2">
            <span
              className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                STATUS_DOT[task.status]
              }`}
            />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{task.title}</span>
                <span className="text-muted-foreground">
                  {t(STATUS_LABEL[task.status])}
                </span>
              </span>
              {task.base || task.head ? (
                <span className="block text-muted-foreground">
                  {task.base ?? "?"}..{task.head ?? "?"}
                </span>
              ) : null}
              {task.review ? (
                <span className="block text-muted-foreground">
                  {t("审查")}：{t(REVIEW_LABEL[task.review])}
                </span>
              ) : null}
              {task.notes ? (
                <span className="block text-muted-foreground">{task.notes}</span>
              ) : null}
              {task.brief && workspace ? (
                <TaskBrief workspace={workspace} path={task.brief} />
              ) : null}
              {task.base && task.head && workspace ? (
                <TaskReview workspace={workspace} task={task} />
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
