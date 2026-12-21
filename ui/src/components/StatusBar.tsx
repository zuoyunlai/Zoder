import { useState } from "react";
import { contextPercent, contextZone } from "../contextUsage";
import { useT } from "../i18n";
import type { ContextReport } from "../acp/connection";
import type { TranscriptItem } from "../acp/transcript";
import { useAppStore, type ConnectionStatus, type Usage } from "../state/store";
import { formatCost, type SessionUsage, type UsageTotals } from "../usage";
import { ContextInspector } from "./ContextInspector";

export interface StatusBarProps {
  status: ConnectionStatus;
  provider?: string;
  model?: string;
  usage: Usage | null;
  sessionUsage?: SessionUsage | null;
  contextReport?: ContextReport | null;
  onLoadContextReport?: () => void;
  messageItems?: TranscriptItem[];
  sessionId?: string | null;
  backendId?: string;
  indexing?: boolean;
  onUndoFiles?: () => void;
}

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connecting: "连接中",
  ready: "就绪",
  streaming: "生成中",
  error: "连接异常",
};

const STATUS_DOT: Record<ConnectionStatus, string> = {
  connecting: "bg-amber-500 animate-pulse",
  ready: "bg-emerald-500",
  streaming: "bg-sky-500 animate-pulse",
  error: "bg-destructive",
};

function formatTokens(value: number): string {
  return value.toLocaleString("zh-CN");
}

export function StatusBar({
  status,
  provider,
  model,
  usage,
  sessionUsage,
  contextReport,
  onLoadContextReport,
  messageItems,
  sessionId,
  backendId,
  indexing = false,
  onUndoFiles,
}: StatusBarProps) {
  const t = useT();
  const storeItems = useAppStore((state) => state.items);
  const items = messageItems ?? storeItems;
  const [copied, setCopied] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const percent = contextPercent(usage);
  const zone = contextZone(percent);
  const usageClass =
    percent === null
      ? ""
      : percent >= 95
        ? "text-destructive"
        : zone === "critical"
          ? "text-amber-600 dark:text-amber-400"
          : zone === "warning"
            ? "text-amber-600/80 dark:text-amber-400/80"
            : "";
  const usageText = usage
    ? `${usage.used.toLocaleString("zh-CN")} / ${usage.size.toLocaleString("zh-CN")}${
        percent !== null ? ` (${percent}%)` : ""
      }`
    : "";
  const turnUsage = sessionUsage?.turn.messages ? sessionUsage.turn : null;
  const totalUsage = sessionUsage?.session.messages
    ? sessionUsage.session
    : null;
  const costText = (totals: UsageTotals) =>
    totals.costKnown ? formatCost(totals.cost) : t("成本未知");
  const costTitle = totalUsage
    ? [
        t("输入 {input} · 输出 {output} · 缓存读取 {cached}", {
          input: totalUsage.input.toLocaleString("zh-CN"),
          output: totalUsage.output.toLocaleString("zh-CN"),
          cached: totalUsage.cacheRead.toLocaleString("zh-CN"),
        }),
        totalUsage.elapsedMs > 0
          ? t("耗时 {seconds} 秒", {
              seconds: Math.round(totalUsage.elapsedMs / 1000),
            })
          : null,
        totalUsage.costKnown
          ? totalUsage.estimated
            ? t("按 API 价估算")
            : t("供应商回报成本")
          : t("部分调用未返回成本"),
      ]
        .filter(Boolean)
        .join("\n")
    : undefined;

  async function copyUsage() {
    if (!usage) return;
    try {
      await navigator.clipboard.writeText(usageText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  function toggleReport() {
    const next = !reportOpen;
    setReportOpen(next);
    if (next) onLoadContextReport?.();
  }

  return (
    <footer className="relative flex items-center justify-between border-t border-sidebar-border bg-sidebar px-4 py-1.5 text-xs text-muted-foreground">
      <span className="flex items-center gap-2">
        <span className={`h-2 w-2 rounded-full ${STATUS_DOT[status]}`} />
        {t(STATUS_LABEL[status])}
      </span>
      <span className="flex items-center gap-4">
        {indexing ? (
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />
            {t("符号索引中…")}
          </span>
        ) : null}
        {provider ? <span>{provider}</span> : null}
        {model ? <span>{model}</span> : null}
        {onUndoFiles ? (
          <button
            type="button"
            onClick={onUndoFiles}
            title={t("恢复模型在上一轮改动的文件")}
            aria-label={t("撤销上轮文件")}
            className="rounded-md border border-border/70 px-2 py-0.5 transition-colors hover:bg-accent hover:text-foreground"
          >
            {t("撤销上轮文件")}
          </button>
        ) : null}
        {usage ? (
          <button
            type="button"
            onClick={toggleReport}
            title={
              zone === "critical"
                ? t("上下文已用 {percent}%，建议压缩或新开会话", {
                    percent: percent ?? 0,
                  })
                : t("上下文用量")
            }
            aria-label={t("上下文用量")}
            className={`flex items-center gap-1.5 ${usageClass}`}
          >
            <span className="h-1.5 w-10 overflow-hidden rounded-full bg-muted">
              <span
                className="block h-full rounded-full bg-current"
                style={{ width: `${percent ?? 0}%` }}
              />
            </span>
            {usageText}
          </button>
        ) : null}
        {zone === "critical" ? (
          <span className="text-amber-600 dark:text-amber-400">
            {t("上下文较满，建议压缩或新开会话")}
          </span>
        ) : null}
        {totalUsage ? (
          <span title={costTitle}>
            {turnUsage
              ? t("本轮 {turn} · 累计 {total}", {
                  turn: costText(turnUsage),
                  total: costText(totalUsage),
                })
              : t("累计 {cost}", { cost: costText(totalUsage) })}
          </span>
        ) : null}
      </span>
      {reportOpen ? (
        <div
          role="dialog"
          aria-label={t("上下文构成")}
          className="app-popover absolute right-4 bottom-full z-30 mb-2 w-80 rounded-xl p-3 text-xs"
        >
          {contextReport ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">
                  {contextReport.model.modelName}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {formatTokens(contextReport.totalTokens)} /{" "}
                  {formatTokens(contextReport.model.contextLimit)}
                </span>
              </div>
              {contextReport.autoCompactionPending ? (
                <p className="mt-1 text-amber-600 dark:text-amber-400">
                  {t("下一轮将自动压缩")}
                </p>
              ) : null}
              {contextReport.providerManagesContext ? (
                <p className="mt-2 text-muted-foreground">
                  {t("该 provider 自行管理上下文，无法拆分")}
                </p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {contextReport.segments.map((segment, index) => {
                    const share = contextReport.totalTokens
                      ? Math.round(
                          (segment.tokenCount /
                            contextReport.totalTokens) *
                            100,
                        )
                      : 0;
                    return (
                      <li key={`${segment.category}-${index}`}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate" title={segment.source}>
                            {segment.label}
                          </span>
                          <span className="shrink-0 text-muted-foreground">
                            {formatTokens(segment.tokenCount)}
                          </span>
                        </div>
                        <span className="mt-0.5 block h-1 overflow-hidden rounded-full bg-muted">
                          <span
                            className="block h-full rounded-full bg-foreground/40"
                            style={{ width: `${share}%` }}
                          />
                        </span>
                        {segment.parts?.length ? (
                          <ul className="mt-0.5 space-y-0.5 pl-3 text-[11px] text-muted-foreground">
                            {segment.parts.map((part, partIndex) => (
                              <li
                                key={`${part.label}-${partIndex}`}
                                className="flex items-center justify-between gap-2"
                              >
                                <span className="truncate" title={part.source}>
                                  {part.label}
                                </span>
                                <span className="shrink-0">
                                  {formatTokens(part.tokenCount)}
                                </span>
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
              <button
                type="button"
                onClick={() => void copyUsage()}
                className="mt-2 w-full rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
              >
                {copied ? t("已复制") : t("复制用量")}
              </button>
              <button
                type="button"
                onClick={() => setInspectorOpen(true)}
                className="mt-1 w-full rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
              >
                {t("上下文检查器")}
              </button>
            </>
          ) : (
            <p className="text-muted-foreground">{usageText}</p>
          )}
        </div>
      ) : null}
      {inspectorOpen && contextReport ? (
        <ContextInspector
          key={`${backendId ?? ""}:${sessionId ?? "no-session"}`}
          report={contextReport}
          messageItems={items}
          sessionId={sessionId}
          backendId={backendId}
          onClose={() => setInspectorOpen(false)}
        />
      ) : null}
    </footer>
  );
}
