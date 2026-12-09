import { useEffect, useMemo, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  FileText,
  ListChecks,
  ShieldCheck,
} from "lucide-react";
import { useT } from "../i18n";
import {
  parseSpec,
  specFileKind,
  specFilePaths,
  type SpecDefinition,
  type SpecDocuments,
  type SpecSummary,
  type SpecTask,
} from "../specs";

type SpecTab = "product" | "tech" | "tasks";

interface SpecPanelProps {
  workspace: string;
  specId: string;
  selectedFile: string;
  fileContent: string | null;
  onOpenFile: (path: string, line?: number) => void;
}

const TABS: Array<{ id: SpecTab; label: string }> = [
  { id: "product", label: "PRODUCT" },
  { id: "tech", label: "TECH" },
  { id: "tasks", label: "TASKS" },
];

export function SpecPanel({
  workspace,
  specId,
  selectedFile,
  fileContent,
  onOpenFile,
}: SpecPanelProps) {
  const t = useT();
  const paths = useMemo(() => specFilePaths(specId), [specId]);
  const [documents, setDocuments] = useState<SpecDocuments>({
    product: null,
    tech: null,
    tasks: null,
  });
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<SpecTab>(
    () => specFileKind(selectedFile) ?? "product",
  );

  useEffect(() => {
    setTab(specFileKind(selectedFile) ?? "product");
  }, [selectedFile, specId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const selected = selectedFile.replace(/\\/g, "/");
    const load = (relative: string) => {
      if (selected.endsWith(relative) && fileContent !== null) {
        return Promise.resolve(fileContent);
      }
      return invoke<string>("read_workspace_file", {
        workspace,
        relative,
      }).catch(() => null);
    };
    void Promise.all([
      load(paths.product),
      load(paths.tech),
      load(paths.tasks),
    ]).then(([product, tech, tasks]) => {
      if (cancelled) return;
      setDocuments({ product, tech, tasks });
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [workspace, specId, selectedFile, fileContent, paths]);

  const summary = useMemo(() => parseSpec(specId, documents), [specId, documents]);

  if (loading) {
    return <p className="p-3 text-xs text-muted-foreground">{t("加载中…")}</p>;
  }
  if (!documents.product && !documents.tech) {
    return (
      <p className="p-3 text-xs text-muted-foreground">
        {t("未找到规格文件")}
      </p>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {specId}
        </span>
        {summary.status ? (
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {t(summary.status)}
          </span>
        ) : null}
        {summary.product.clarifications > 0 ? (
          <span className="flex shrink-0 items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
            <AlertTriangle className="h-3 w-3" />
            {t("待澄清 {count}", { count: summary.product.clarifications })}
          </span>
        ) : null}
      </div>

      <div className="flex items-center gap-1 border-b border-border px-3 py-1.5">
        {TABS.map((item) => {
          const missing = !documents[item.id];
          return (
            <button
              key={item.id}
              type="button"
              aria-label={item.label}
              aria-pressed={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] ${
                tab === item.id
                  ? "border-primary/50 bg-primary/10 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {item.label}
              {missing ? (
                <span className="text-[10px] text-muted-foreground">
                  {t("未创建")}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
        {tab === "product" ? (
          <ProductView
            summary={summary}
            productPath={paths.product}
            onOpenFile={onOpenFile}
          />
        ) : tab === "tech" ? (
          <TechView
            summary={summary}
            techPath={paths.tech}
            onOpenFile={onOpenFile}
          />
        ) : (
          <TasksView
            summary={summary}
            tasksPath={paths.tasks}
            onOpenFile={onOpenFile}
          />
        )}
      </div>
    </div>
  );
}

function SpecCard({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border/70 bg-card p-3">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-xs font-semibold">{title}</h3>
        {count !== undefined ? (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {count}
          </span>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function SpecText({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{text}</p>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
      {text}
    </p>
  );
}

function ProductView({
  summary,
  productPath,
  onOpenFile,
}: {
  summary: SpecSummary;
  productPath: string;
  onOpenFile: (path: string, line?: number) => void;
}) {
  const t = useT();
  if (!summary.product.goals && summary.product.requirements.length === 0) {
    return <Empty text={t("未找到 PRODUCT.md")} />;
  }
  return (
    <>
      {summary.product.goals ? (
        <SpecCard title={t("目标")}>
          <SpecText text={summary.product.goals} />
        </SpecCard>
      ) : null}
      {summary.product.nonGoals ? (
        <SpecCard title={t("非目标")}>
          <SpecText text={summary.product.nonGoals} />
        </SpecCard>
      ) : null}
      <SpecCard
        title={t("功能需求")}
        count={summary.product.requirements.length}
      >
        <ul className="space-y-1.5">
          {summary.product.requirements.map((item) => (
            <RequirementRow
              key={item.id}
              item={item}
              path={productPath}
              coverage={summary.product.coverage[item.id] ?? []}
              onOpenFile={onOpenFile}
            />
          ))}
        </ul>
      </SpecCard>
      <SpecCard
        title={t("验收标准")}
        count={summary.product.acceptance.length}
      >
        <ul className="space-y-1.5">
          {summary.product.acceptance.map((item) => (
            <DefinitionRow
              key={item.id}
              item={item}
              path={productPath}
              onOpenFile={onOpenFile}
            />
          ))}
        </ul>
      </SpecCard>
      <SpecCard title={t("成功标准")} count={summary.product.success.length}>
        <ul className="space-y-1.5">
          {summary.product.success.map((item) => (
            <DefinitionRow
              key={item.id}
              item={item}
              path={productPath}
              onOpenFile={onOpenFile}
            />
          ))}
        </ul>
      </SpecCard>
      {summary.product.invariants ? (
        <SpecCard title={t("不变量")}>
          <SpecText text={summary.product.invariants} />
        </SpecCard>
      ) : null}
      {summary.product.assumptions ? (
        <SpecCard title={t("假设")}>
          <SpecText text={summary.product.assumptions} />
        </SpecCard>
      ) : null}
    </>
  );
}

function RequirementRow({
  item,
  path,
  coverage,
  onOpenFile,
}: {
  item: SpecDefinition;
  path: string;
  coverage: string[];
  onOpenFile: (path: string, line?: number) => void;
}) {
  const t = useT();
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpenFile(path, item.line)}
        className="w-full rounded px-1.5 py-1 text-left hover:bg-accent"
      >
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">
            {item.id}
          </span>
          <span className="min-w-0 break-words text-xs">{item.text}</span>
        </span>
        <span className="mt-0.5 block text-[10px] text-muted-foreground">
          {coverage.length > 0
            ? t("由 {ids} 覆盖", { ids: coverage.join(", ") })
            : t("未被验收覆盖")}
        </span>
      </button>
    </li>
  );
}

function DefinitionRow({
  item,
  path,
  onOpenFile,
}: {
  item: SpecDefinition;
  path: string;
  onOpenFile: (path: string, line?: number) => void;
}) {
  const refs = `${item.meta} ${item.text}`.match(/\b(?:FR|NFR)-\d{3}\b/g) ?? [];
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpenFile(path, item.line)}
        className="w-full rounded px-1.5 py-1 text-left hover:bg-accent"
      >
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">
            {item.id}
          </span>
          {refs.map((ref) => (
            <span
              key={ref}
              className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground"
            >
              {ref}
            </span>
          ))}
          <span className="min-w-0 break-words text-xs">{item.text}</span>
        </span>
      </button>
    </li>
  );
}

function TechView({
  summary,
  techPath,
  onOpenFile,
}: {
  summary: SpecSummary;
  techPath: string;
  onOpenFile: (path: string, line?: number) => void;
}) {
  const t = useT();
  const total =
    summary.tech.constitution.checked + summary.tech.constitution.unchecked;
  const unchecked = summary.tech.constitution.items.filter(
    (item) => !item.checked,
  );
  if (total === 0 && summary.tech.complexity === null) {
    return <Empty text={t("未找到 TECH.md")} />;
  }
  return (
    <>
      <SpecCard title={t("宪法检查")}>
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="text-xs">
            {t("通过 {checked}/{total}", {
              checked: summary.tech.constitution.checked,
              total,
            })}
          </span>
          <ProgressBar value={total === 0 ? 0 : summary.tech.constitution.checked / total} />
        </div>
        {unchecked.length > 0 ? (
          <ul className="mt-2 space-y-1">
            {unchecked.map((item) => (
              <li key={item.line}>
                <button
                  type="button"
                  onClick={() => onOpenFile(techPath, item.line)}
                  className="flex w-full items-start gap-1.5 rounded px-1 py-0.5 text-left text-xs text-destructive hover:bg-accent"
                >
                  <Circle className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>{item.text}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </SpecCard>
      <SpecCard title={t("复杂度跟踪")}>
        <SpecText text={summary.tech.complexity ?? t("无")} />
      </SpecCard>
      <button
        type="button"
        onClick={() => onOpenFile(techPath, 1)}
        className="w-full rounded-md border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent"
      >
        {t("在文件中查看")}
      </button>
    </>
  );
}

function TasksView({
  summary,
  tasksPath,
  onOpenFile,
}: {
  summary: SpecSummary;
  tasksPath: string;
  onOpenFile: (path: string, line?: number) => void;
}) {
  const t = useT();
  if (summary.tasks.total === 0) {
    return <Empty text={t("TASKS.md 尚未创建")} />;
  }
  return (
    <>
      <SpecCard title={t("任务")}>
        <div className="flex items-center gap-2">
          <ListChecks className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="text-xs">
            {t("已完成 {done}/{total}", {
              done: summary.tasks.done,
              total: summary.tasks.total,
            })}
          </span>
          <ProgressBar
            value={
              summary.tasks.total === 0
                ? 0
                : summary.tasks.done / summary.tasks.total
            }
          />
        </div>
      </SpecCard>
      {summary.tasks.phases.map((phase) => (
        <SpecCard
          key={phase.title}
          title={phase.title}
          count={phase.tasks.length}
        >
          <ul className="space-y-1.5">
            {phase.tasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                path={tasksPath}
                onOpenFile={onOpenFile}
              />
            ))}
          </ul>
        </SpecCard>
      ))}
      {summary.tasks.phases.length === 0 ? (
        <Empty text={t("没有任务")} />
      ) : null}
    </>
  );
}

function TaskRow({
  task,
  path,
  onOpenFile,
}: {
  task: SpecTask;
  path: string;
  onOpenFile: (path: string, line?: number) => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpenFile(path, task.line)}
        className="flex w-full items-start gap-1.5 rounded px-1.5 py-1 text-left hover:bg-accent"
      >
        {task.checked ? (
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
        ) : (
          <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">
              {task.id}
            </span>
            {task.refs.map((ref) => (
              <span
                key={ref}
                className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground"
              >
                {ref}
              </span>
            ))}
            <span className={`break-words text-xs ${task.checked ? "text-muted-foreground line-through" : ""}`}>
              {task.text}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
}

function ProgressBar({ value }: { value: number }) {
  const percent = Math.max(0, Math.min(1, value));
  return (
    <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
      <div
        className="h-full rounded-full bg-primary transition-[width]"
        style={{ width: `${Math.round(percent * 100)}%` }}
      />
    </div>
  );
}
