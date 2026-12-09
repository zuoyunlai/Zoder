import {
  memo,
  useDeferredValue,
  useMemo,
  useState,
} from "react";
import { Check, Copy, FileText, GitBranch, Quote, RotateCcw, Zap } from "lucide-react";
import { transcriptText, type TranscriptItem } from "../acp/transcript";
import { splitStableMarkdown } from "../acp/markdownSplit";
import { useT } from "../i18n";
import { formatCost, type WireUsage } from "../usage";
import { MarkdownMessage } from "./MarkdownMessage";

type BubbleItem = Extract<
  TranscriptItem,
  { kind: "user" | "assistant" | "thought" | "error" | "notice" }
>;

function CopyButton({ text, dark }: { text: string; dark?: boolean }) {
  const t = useT();
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  return (
    <button
      type="button"
      aria-label={copied ? t("已复制") : t("复制消息")}
      title={copied ? t("已复制") : t("复制消息")}
      onClick={() => void copy()}
      className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 ${
        dark
          ? "text-primary-surface-foreground/70 hover:text-primary-surface-foreground"
          : "text-muted-foreground hover:text-foreground"
      }`}
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      {copied ? t("已复制") : t("复制")}
    </button>
  );
}

function compactTokens(value: number): string {
  const trim = (text: string) => text.replace(/\.0$/, "");
  if (value >= 1_000_000) {
    return `${trim((value / 1_000_000).toFixed(value < 10_000_000 ? 1 : 0))}m`;
  }
  if (value >= 1000) {
    return `${trim((value / 1000).toFixed(value < 10_000 ? 1 : 0))}k`;
  }
  return String(value);
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

function formatLatency(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function UsageRow({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="text-right text-foreground tabular-nums">
        {value}
        {hint ? (
          <span className="ml-1 text-muted-foreground">{hint}</span>
        ) : null}
      </dd>
    </div>
  );
}

function UsageFooter({ usage }: { usage: WireUsage }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  const total = usage.totalTokens ?? input + output;
  const cacheRead = usage.cacheReadTokens ?? 0;
  const elapsed = usage.elapsedMs ?? 0;
  const ttft = usage.timeToFirstTokenMs ?? 0;
  const speed =
    elapsed > 0 && output > 0
      ? Math.round(output / (elapsed / 1000))
      : null;
  const cost = usage.cost ?? null;
  const estimated = usage.costSource === "estimated";
  const costText =
    cost === null ? null : `${estimated ? "~" : ""}${formatCost(cost)}`;
  const summary = [
    speed ? `${speed} tok/s` : null,
    costText,
    total > 0 ? `${compactTokens(total)} tok` : null,
  ].filter((part): part is string => Boolean(part));
  if (summary.length === 0) return null;

  const tokenRows = [
    input > 0
      ? { label: t("输入"), value: compactTokens(input) }
      : null,
    cacheRead > 0
      ? {
          label: t("缓存读取"),
          value: compactTokens(cacheRead),
          hint:
            input > 0
              ? t("（占输入的 {percent}%）", {
                  percent: Math.round((cacheRead / input) * 100),
                })
              : undefined,
        }
      : null,
    output > 0
      ? { label: t("输出"), value: compactTokens(output) }
      : null,
    total > 0
      ? { label: t("总计"), value: compactTokens(total) }
      : null,
  ].filter((row): row is { label: string; value: string; hint?: string } =>
    Boolean(row),
  );
  const timingRows = [
    ttft > 0
      ? { label: t("首个词元"), value: formatLatency(ttft) }
      : null,
    elapsed > 0
      ? { label: t("总耗时"), value: formatDuration(elapsed) }
      : null,
    speed
      ? { label: t("速度"), value: `${speed} tok/s` }
      : null,
  ].filter((row): row is { label: string; value: string } => Boolean(row));
  const costRows = costText
    ? [
        {
          label: t("费用"),
          value: costText,
          hint: estimated ? t("（估算）") : undefined,
        },
      ]
    : [];

  return (
    <span
      className="relative ml-auto"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={t("用量详情")}
        aria-expanded={open}
        onClick={() => setOpen(true)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 tabular-nums"
      >
        <Zap className="h-3 w-3 shrink-0" />
        <span className="truncate">{summary.join(" · ")}</span>
      </button>
      {open ? (
        <div
          role="tooltip"
          className="app-popover absolute bottom-full right-0 z-30 mb-2 w-64 rounded-xl p-3 text-[11px]"
        >
          <span
            aria-hidden="true"
            className="absolute -bottom-[5px] right-5 h-2 w-2 rotate-45 border-r border-b border-[var(--popover-border)] bg-popover"
          />
          <dl className="space-y-1">
            {tokenRows.map((row) => (
              <UsageRow key={row.label} {...row} />
            ))}
          </dl>
          {timingRows.length > 0 ? (
            <>
              <div className="my-2 border-t border-border/60" />
              <dl className="space-y-1">
                {timingRows.map((row) => (
                  <UsageRow key={row.label} {...row} />
                ))}
              </dl>
            </>
          ) : null}
          {costRows.length > 0 ? (
            <>
              <div className="my-2 border-t border-border/60" />
              <dl className="space-y-1">
                {costRows.map((row) => (
                  <UsageRow key={row.label} {...row} />
                ))}
              </dl>
            </>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}

function MessageBubbleComponent({
  item,
  showThinking = false,
  onRegenerate,
  onQuote,
  onBranch,
}: {
  item: BubbleItem;
  showThinking?: boolean;
  onRegenerate?: () => void;
  onQuote?: (text: string) => void;
  onBranch?: (itemId: string) => void;
}) {
  const t = useT();
  const text = transcriptText(item);
  const deferredText = useDeferredValue(
    item.kind === "assistant" ? text : "",
  );
  const split = useMemo(
    () => splitStableMarkdown(deferredText),
    [deferredText],
  );
  if (item.kind === "notice") {
    return (
      <div
        role="separator"
        aria-label={t(item.text)}
        data-item-id={item.id}
        className="my-1 flex items-center gap-2 text-[11px] text-muted-foreground"
      >
        <span className="h-px flex-1 bg-border" />
        <span>{t(item.text)}</span>
        <span className="h-px flex-1 bg-border" />
      </div>
    );
  }

  if (item.kind === "error") {
    return (
      <div
        role="alert"
        data-item-id={item.id}
        className="rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
      >
        {text}
      </div>
    );
  }

  if (item.kind === "thought") {
    if (showThinking) {
      return (
      <div
        data-item-id={item.id}
        className="border-l-2 border-border pl-3 whitespace-pre-wrap text-xs italic text-muted-foreground"
      >
          {text}
        </div>
      );
    }
    return (
      <details data-item-id={item.id} className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none italic">
          {t("思考过程")}
        </summary>
        <div className="mt-1 whitespace-pre-wrap italic">{text}</div>
      </details>
    );
  }

  const isUser = item.kind === "user";

  if (isUser) {
    const attachments = item.attachments ?? [];
    return (
      <div
        data-item-id={item.id}
        className="group flex max-w-[80%] flex-col items-end gap-0.5 self-end"
      >
        {attachments.length > 0 ? (
          <div className="flex max-w-full flex-wrap justify-end gap-1.5">
            {attachments.map((attachment, index) =>
              attachment.kind === "image" && attachment.dataUrl ? (
                <img
                  key={`${attachment.name}-${index}`}
                  src={attachment.dataUrl}
                  alt={attachment.name}
                  title={attachment.name}
                  className="max-h-48 max-w-full rounded-lg border border-border object-contain"
                />
              ) : (
                <span
                  key={`${attachment.name}-${index}`}
                  className="flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-1 text-xs text-foreground"
                >
                  <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className="max-w-64 truncate">{attachment.name}</span>
                </span>
              ),
            )}
          </div>
        ) : null}
        {text ? (
          <div className="min-w-0 break-words whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary-surface px-3.5 py-2 text-sm text-primary-surface-foreground shadow-sm">
            {text}
          </div>
        ) : null}
        {text ? (
          <span className="flex items-center gap-1">
            <CopyButton text={text} dark />
            {onBranch ? (
              <button
                type="button"
                aria-label={t("分支")}
                title={t("分支")}
                onClick={() => onBranch(item.id)}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-primary-surface-foreground/70 opacity-0 transition-opacity hover:text-primary-surface-foreground focus-visible:opacity-100 group-hover:opacity-100"
              >
                <GitBranch className="h-3 w-3" />
                {t("分支")}
              </button>
            ) : null}
            {onQuote ? (
              <button
                type="button"
                aria-label={t("引用消息")}
                title={t("引用消息")}
                onClick={() => onQuote(text)}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-primary-surface-foreground/70 opacity-0 transition-opacity hover:text-primary-surface-foreground focus-visible:opacity-100 group-hover:opacity-100"
              >
                <Quote className="h-3 w-3" />
                {t("引用")}
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div
      data-item-id={item.id}
      className="group flex max-w-[85%] flex-col items-start gap-0.5 self-start"
    >
      <div className="min-w-0 break-words rounded-2xl rounded-bl-md border border-border/60 bg-card px-3.5 py-2.5 text-sm text-foreground shadow-[var(--shadow-raised)]">
        {split.stable ? <MarkdownMessage text={split.stable} /> : null}
        <MarkdownMessage text={split.tail} />
      </div>
      <div className="flex w-full items-center gap-1">
        <CopyButton text={text} />
        {onBranch ? (
          <button
            type="button"
            aria-label={t("分支")}
            title={t("分支")}
            onClick={() => onBranch(item.id)}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
          >
            <GitBranch className="h-3 w-3" />
            {t("分支")}
          </button>
        ) : null}
        {onQuote ? (
          <button
            type="button"
            aria-label={t("引用消息")}
            title={t("引用消息")}
            onClick={() => onQuote(text)}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
          >
            <Quote className="h-3 w-3" />
            {t("引用")}
          </button>
        ) : null}
        {onRegenerate ? (
          <button
            type="button"
            aria-label={t("重新生成")}
            title={t("重新生成")}
            onClick={onRegenerate}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
          >
            <RotateCcw className="h-3 w-3" />
            {t("重新生成")}
          </button>
        ) : null}
        {item.kind === "assistant" && item.usage ? (
          <UsageFooter usage={item.usage} />
        ) : null}
      </div>
    </div>
  );
}

export const MessageBubble = memo(MessageBubbleComponent);
