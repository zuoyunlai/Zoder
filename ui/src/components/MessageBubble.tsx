import {
  memo,
  useDeferredValue,
  useMemo,
  useState,
} from "react";
import { Check, Copy, FileText, GitBranch, Quote, RotateCcw } from "lucide-react";
import { transcriptText, type TranscriptItem } from "../acp/transcript";
import { splitStableMarkdown } from "../acp/markdownSplit";
import { useT } from "../i18n";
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
          ? "text-primary-foreground/70 hover:text-primary-foreground"
          : "text-muted-foreground hover:text-foreground"
      }`}
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      {copied ? t("已复制") : t("复制")}
    </button>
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
          <div className="min-w-0 break-words whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm text-primary-foreground shadow-sm">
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
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-primary-foreground/70 opacity-0 transition-opacity hover:text-primary-foreground focus-visible:opacity-100 group-hover:opacity-100"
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
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-primary-foreground/70 opacity-0 transition-opacity hover:text-primary-foreground focus-visible:opacity-100 group-hover:opacity-100"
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
      <div className="flex items-center gap-1">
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
      </div>
    </div>
  );
}

export const MessageBubble = memo(MessageBubbleComponent);
