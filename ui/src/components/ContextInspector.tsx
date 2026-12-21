import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Copy, X } from "lucide-react";
import type { ContextReport } from "../acp/connection";
import type { TranscriptItem } from "../acp/transcript";
import { useT } from "../i18n";
import { estimateMessages, type MessageEstimate } from "../messageEstimates";
import { redactText } from "../redaction";
import {
  listTranscriptArchives,
  readTranscriptArchive,
  type TranscriptArchiveMeta,
} from "../transcripts";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";

export interface ContextInspectorProps {
  report: ContextReport;
  messageItems?: TranscriptItem[];
  sessionId?: string | null;
  backendId?: string;
  onClose: () => void;
}

function formatTokens(value: number): string {
  return value.toLocaleString("zh-CN");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ContextInspector({
  report,
  messageItems,
  sessionId,
  backendId,
  onClose,
}: ContextInspectorProps) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [estimates] = useState<MessageEstimate[]>(() =>
    messageItems ? estimateMessages(messageItems, t) : [],
  );
  const [archives, setArchives] = useState<TranscriptArchiveMeta[]>([]);
  const [archiveContent, setArchiveContent] = useState<string | null>(null);
  const [archiveError, setArchiveError] = useState(false);
  const [archiveCopied, setArchiveCopied] = useState(false);
  const estimateTotal = estimates.reduce(
    (sum, estimate) => sum + estimate.tokens,
    0,
  );

  useEffect(() => {
    let alive = true;
    setArchiveContent(null);
    setArchiveError(false);
    setArchiveCopied(false);
    if (!sessionId) {
      setArchives([]);
      return;
    }
    void listTranscriptArchives(sessionId, backendId).then((list) => {
      if (alive) setArchives(list);
    });
    return () => {
      alive = false;
    };
  }, [sessionId, backendId]);

  async function viewArchive(id: string) {
    if (!sessionId) return;
    const content = await readTranscriptArchive(sessionId, id, backendId);
    if (content === null) {
      setArchiveError(true);
      return;
    }
    setArchiveError(false);
    setArchiveContent(content);
  }

  async function copyArchive() {
    if (archiveContent === null) return;
    try {
      await navigator.clipboard.writeText(redactText(archiveContent));
      setArchiveCopied(true);
    } catch {
      // Clipboard access can be denied; the text stays visible for manual copy.
    }
  }

  // Mounted only while the inspector is open (StatusBar gates it), so Escape needs
  // no `isEnabled`: this component is the dialog layer for as long as it exists.
  useShortcutScope("dialog", { onEscape: onClose });

  const share = (tokens: number) =>
    report.totalTokens > 0
      ? Math.round((tokens / report.totalTokens) * 100)
      : 0;

  function toggle(key: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function copyJson() {
    const payload = {
      model: report.model,
      totalTokens: report.totalTokens,
      autoCompactionPending: report.autoCompactionPending,
      providerManagesContext: report.providerManagesContext,
      messageEstimates: estimates.map((estimate) => ({
        label: redactText(estimate.label),
        tokens: estimate.tokens,
      })),
      segments: report.segments.map((segment) => ({
        category: segment.category,
        label: segment.label,
        source: segment.source,
        tokenCount: segment.tokenCount,
        contentPreview: segment.contentPreview
          ? redactText(segment.contentPreview)
          : undefined,
        parts: segment.parts?.map((part) => ({
          label: part.label,
          source: part.source,
          tokenCount: part.tokenCount,
          contentPreview: part.contentPreview
            ? redactText(part.contentPreview)
            : undefined,
        })),
      })),
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("上下文检查器")}
      className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="app-dialog flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <div className="min-w-0">
            <p className="text-sm font-medium">{t("上下文检查器")}</p>
            <p className="truncate text-xs text-muted-foreground">
              {report.model.modelName} · {formatTokens(report.totalTokens)} /{" "}
              {formatTokens(report.model.contextLimit)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void copyJson()}
            className="ml-auto flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <Copy className="h-3.5 w-3.5" />
            {copied ? t("已复制") : t("复制 JSON")}
          </button>
          <button
            type="button"
            aria-label={t("关闭")}
            onClick={onClose}
            className="rounded p-1 text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="overflow-auto p-4">
          {report.providerManagesContext ? (
            <p className="mb-3 text-xs text-muted-foreground">
              {t("该 provider 自行管理上下文，无法拆分")}
            </p>
          ) : null}
          {report.autoCompactionPending ? (
            <p className="mb-3 text-xs text-amber-600 dark:text-amber-400">
              {t("下一轮将自动压缩")}
            </p>
          ) : null}
          <ul className="space-y-3">
            {report.segments.map((segment, index) => {
              const key = `${segment.category}-${index}`;
              const open = expanded.has(key);
              const hasDetail =
                Boolean(segment.contentPreview) ||
                Boolean(segment.parts?.length);
              return (
                <li
                  key={key}
                  className="rounded-lg border border-border p-2.5"
                >
                  <button
                    type="button"
                    disabled={!hasDetail}
                    aria-expanded={open}
                    onClick={() => toggle(key)}
                    className="flex w-full items-center gap-2 text-left text-xs disabled:cursor-default"
                  >
                    {hasDetail ? (
                      open ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      )
                    ) : (
                      <span className="w-3.5 shrink-0" />
                    )}
                    <span
                      className="min-w-0 flex-1 truncate font-medium"
                      title={segment.source}
                    >
                      {segment.label}
                    </span>
                    <span className="shrink-0 text-muted-foreground">
                      {formatTokens(segment.tokenCount)} ·{" "}
                      {share(segment.tokenCount)}%
                    </span>
                  </button>
                  <span className="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
                    <span
                      className="block h-full rounded-full bg-foreground/40"
                      style={{ width: `${share(segment.tokenCount)}%` }}
                    />
                  </span>
                  {open ? (
                    <div className="mt-2 space-y-2">
                      {segment.contentPreview ? (
                        <div>
                          <p className="text-[11px] font-medium text-muted-foreground">
                            {segment.category === "compaction_summary"
                              ? t("压缩摘要（可能含敏感内容）")
                              : t("内容预览")}
                          </p>
                          <pre className="mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-[11px]">
                            {redactText(segment.contentPreview)}
                          </pre>
                        </div>
                      ) : null}
                      {segment.parts?.length ? (
                        <ul className="space-y-1.5">
                          {segment.parts.map((part, partIndex) => (
                            <li
                              key={`${part.label}-${partIndex}`}
                              className="flex items-start justify-between gap-2 text-[11px]"
                            >
                              <span
                                className="min-w-0 flex-1 truncate"
                                title={part.source}
                              >
                                {part.label}
                              </span>
                              <span className="shrink-0 text-muted-foreground">
                                {formatTokens(part.tokenCount)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {estimates.length > 0 ? (
            <section className="mt-4 border-t border-border pt-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-medium">
                  {t("会话消息（估算）")}
                </h3>
                <span className="text-[11px] text-muted-foreground">
                  {formatTokens(estimateTotal)}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {t("按字符数估算，与 goose 统计可能不同")}
              </p>
              <ul className="mt-2 space-y-1">
                {estimates.map((estimate, index) => {
                  const share =
                    estimateTotal > 0
                      ? Math.round((estimate.tokens / estimateTotal) * 100)
                      : 0;
                  return (
                    <li key={`${estimate.label}-${index}`} className="text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 flex-1 truncate">
                          {estimate.label}
                        </span>
                        <span className="shrink-0 text-muted-foreground">
                          {formatTokens(estimate.tokens)} · {share}%
                        </span>
                      </div>
                      <span className="mt-0.5 block h-1 overflow-hidden rounded-full bg-muted">
                        <span
                          className="block h-full rounded-full bg-sky-500/60"
                          style={{ width: `${share}%` }}
                        />
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
          <section className="mt-4 border-t border-border pt-3">
            <h3 className="text-xs font-medium">{t("压缩前归档")}</h3>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {t("压缩触发时自动保存当前会话记录")}
            </p>
            {archiveError ? (
              <p className="mt-1 text-[11px] text-destructive">
                {t("归档加载失败")}
              </p>
            ) : null}
            {archives.length === 0 ? (
              <p className="mt-1 text-[11px] text-muted-foreground">
                {t("暂无归档")}
              </p>
            ) : (
              <ul className="mt-2 space-y-1">
                {archives.map((archive) => (
                  <li
                    key={archive.id}
                    className="flex items-center justify-between gap-2 text-[11px]"
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {new Date(archive.createdAt).toLocaleString()}
                    </span>
                    <span className="shrink-0 text-muted-foreground">
                      {formatBytes(archive.bytes)}
                    </span>
                    <button
                      type="button"
                      onClick={() => void viewArchive(archive.id)}
                      className="shrink-0 rounded border border-border px-1.5 py-0.5 text-muted-foreground hover:text-foreground"
                    >
                      {t("查看归档")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {archiveContent !== null ? (
              <div className="mt-2">
                <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  <span className="min-w-0 flex-1">
                    {t("显示时已脱敏，文件保存在应用数据目录")}
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyArchive()}
                    className="shrink-0 rounded border border-border px-1.5 py-0.5 hover:text-foreground"
                  >
                    {archiveCopied ? t("已复制") : t("复制归档")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setArchiveContent(null)}
                    className="shrink-0 rounded border border-border px-1.5 py-0.5 hover:text-foreground"
                  >
                    {t("关闭归档")}
                  </button>
                </div>
                <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-[11px]">
                  {redactText(archiveContent)}
                </pre>
              </div>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
