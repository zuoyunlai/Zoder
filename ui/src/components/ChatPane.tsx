import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { translate, useT } from "../i18n";
import type { SlashCommand } from "../slashCommands";
import type { PromptAttachment } from "../attachments";
import type { TranscriptItem } from "../acp/transcript";
import { turnDiffs } from "../acp/turnDiff";
import { Composer } from "./Composer";
import type {
  ComposerMenuAction,
  ComposerMode,
  ComposerModel,
  MentionEntry,
} from "./Composer";
import { DiffView } from "./DiffView";
import { MessageBubble } from "./MessageBubble";
import { ToolCallCard } from "./ToolCallCard";

export interface ChatPaneProps {
  items: TranscriptItem[];
  notice?: string | null;
  streaming: boolean;
  draft?: string;
  chips?: ReactNode;
  mode?: ComposerMode;
  model?: ComposerModel;
  menuActions?: ComposerMenuAction[];
  searchMentions?: (query: string) => Promise<MentionEntry[]>;
  contentWidth?: number | null;
  commands?: SlashCommand[];
  lastMessage?: string | null;
  history?: string[];
  showThinking?: boolean;
  onDraftChange?: (text: string) => void;
  onSend: (text: string, attachments: PromptAttachment[]) => void;
  onCancel: () => void;
  onSwitchToApprove?: () => void;
  onRegenerate?: () => void;
}

const PARSE_ERROR_MARKER = "The tool call could not be parsed";

export function degradationReason(items: TranscriptItem[]): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.kind === "user") break;
    if (
      item.kind === "tool" &&
      item.status === "failed" &&
      item.output?.includes(PARSE_ERROR_MARKER)
    ) {
      return translate("模型工具调用解析失败，已按降级阶梯提示改用纯文本");
    }
  }
  return null;
}

export function ChatPane({
  items,
  notice,
  streaming,
  draft,
  chips,
  mode,
  model,
  menuActions,
  searchMentions,
  contentWidth,
  commands,
  lastMessage,
  history,
  showThinking = false,
  onDraftChange,
  onSend,
  onCancel,
  onSwitchToApprove,
  onRegenerate,
}: ChatPaneProps) {
  const t = useT();
  const degraded = degradationReason(items);
  const turn = turnDiffs(items);
  const listRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const [pinned, setPinned] = useState(true);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const composerRef = useRef<HTMLDivElement>(null);
  const [composerHeight, setComposerHeight] = useState(0);
  const findMatches = useMemo(() => {
    const query = findQuery.trim().toLowerCase();
    if (!query) return [];
    const matches: string[] = [];
    for (const item of items) {
      const text =
        item.kind === "tool"
          ? [item.title, item.output ?? "", ...(item.diffs ?? []).map((diff) => diff.path)].join("\n")
          : item.text;
      const haystack = text.toLowerCase();
      let from = 0;
      while (from <= haystack.length) {
        const at = haystack.indexOf(query, from);
        if (at < 0) break;
        matches.push(item.id);
        from = at + query.length;
      }
    }
    return matches;
  }, [items, findQuery]);

  useEffect(() => {
    if (!pinned) return;
    const element = listRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [items, pinned, streaming]);

  useEffect(() => {
    const element = composerRef.current;
    if (!element) return;
    const update = () => setComposerHeight(element.offsetHeight);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() !== "f") return;
      event.preventDefault();
      setFindOpen(true);
      requestAnimationFrame(() => findInputRef.current?.select());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!findOpen || findMatches.length === 0) return;
    setFindIndex(0);
    const target = listRef.current?.querySelector(
      `[data-item-id="${findMatches[0]}"]`,
    );
    target?.scrollIntoView?.({ block: "center" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findQuery, findOpen]);

  function jumpTo(index: number) {
    if (findMatches.length === 0) return;
    const normalized =
      ((index % findMatches.length) + findMatches.length) % findMatches.length;
    setFindIndex(normalized);
    const target = listRef.current?.querySelector(
      `[data-item-id="${findMatches[normalized]}"]`,
    );
    target?.scrollIntoView?.({ block: "center" });
  }

  function scrollToBottom() {
    setPinned(true);
    const element = listRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }

  function handleScroll() {
    const element = listRef.current;
    if (!element) return;
    const distance =
      element.scrollHeight - element.scrollTop - element.clientHeight;
    setPinned(distance < 48);
  }

  function send(text: string, attachments: PromptAttachment[]) {
    setPinned(true);
    onSend(text, attachments);
  }

  return (
    <div className="flex min-h-0 min-w-0 w-full flex-1 flex-col">
      {notice ? (
        <div
          role="status"
          className="mx-4 mt-3 rounded-md border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs text-sky-700 dark:text-sky-300"
        >
          {notice}
        </div>
      ) : null}
      {degraded ? (
        <div
          role="status"
          className="mx-4 mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
        >
          {degraded}
        </div>
      ) : null}
      {findOpen ? (
        <div className="mx-4 mt-3 flex items-center gap-2 rounded-md border border-border bg-card px-2 py-1.5">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={findInputRef}
            autoFocus
            value={findQuery}
            onChange={(event) => {
              setFindQuery(event.target.value);
              setFindIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") {
                setFindOpen(false);
              } else if (event.key === "Enter") {
                event.preventDefault();
                jumpTo(findIndex + (event.shiftKey ? -1 : 1));
              }
            }}
            placeholder={t("在会话中查找")}
            aria-label={t("在会话中查找")}
            className="min-w-0 flex-1 bg-transparent text-xs outline-none"
          />
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {findMatches.length === 0
              ? findQuery.trim()
                ? t("没有结果")
                : ""
              : t("第 {current} / {total} 个", {
                  current: Math.min(findIndex + 1, findMatches.length),
                  total: findMatches.length,
                })}
          </span>
          <button
            type="button"
            aria-label={t("上一个")}
            onClick={() => jumpTo(findIndex - 1)}
            className="rounded p-0.5 text-muted-foreground hover:text-foreground"
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label={t("下一个")}
            onClick={() => jumpTo(findIndex + 1)}
            className="rounded p-0.5 text-muted-foreground hover:text-foreground"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label={t("关闭查找")}
            onClick={() => {
              setFindOpen(false);
              setFindQuery("");
            }}
            className="rounded p-0.5 text-muted-foreground hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
      <div className="relative min-h-0 min-w-0 flex-1">
        <div
          ref={listRef}
          data-testid="message-list"
          onScroll={handleScroll}
          className="chat-scroll absolute inset-0 w-full overflow-x-hidden overflow-y-auto"
          style={{ paddingBottom: composerHeight + 8 }}
        >
          <div
            className="mx-auto flex w-full flex-col gap-3 p-4"
            style={
              contentWidth ? { maxWidth: `${contentWidth}px` } : undefined
            }
          >
          {items.map((item) =>
            item.kind === "tool" ? (
              <ToolCallCard
                key={item.id}
                itemId={item.id}
                title={item.title}
                status={item.status}
                output={item.output}
                diffs={item.diffs}
                onSwitchToApprove={onSwitchToApprove}
              />
            ) : (
              <MessageBubble
                key={item.id}
                item={item}
                showThinking={showThinking}
                onRegenerate={
                  onRegenerate &&
                  item.id === items[items.length - 1]?.id &&
                  items[items.length - 1]?.kind === "assistant"
                    ? onRegenerate
                    : undefined
                }
              />
            ),
          )}
            {turn.length ? (
              <details
                className="mb-2 w-full rounded-md border border-border bg-card text-xs"
              >
                <summary className="cursor-pointer px-3 py-2 font-medium">
                  {t("本轮改动 {count} 个文件", { count: turn.length })}
                </summary>
                <div className="border-t border-border px-3 py-2">
                  {turn.map((diff) => (
                    <DiffView key={diff.path} {...diff} />
                  ))}
                </div>
              </details>
            ) : null}
          </div>
        </div>
        {!pinned ? (
          <button
            type="button"
            aria-label={t("回到底部")}
            title={t("回到底部")}
            onClick={scrollToBottom}
            style={{ bottom: composerHeight + 8 }}
            className="absolute right-3 flex h-8 w-8 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-md hover:text-foreground"
          >
            <ArrowDown className="h-4 w-4" />
          </button>
        ) : null}
        <div ref={composerRef} className="absolute inset-x-0 bottom-0 bg-background">
          <Composer
            streaming={streaming}
            value={draft ?? ""}
            chips={chips}
            mode={mode}
            model={model}
            menuActions={menuActions}
            searchMentions={searchMentions}
            contentWidth={contentWidth}
            commands={commands}
            lastMessage={lastMessage}
            history={history}
            onChange={onDraftChange ?? (() => {})}
            onSend={send}
            onCancel={onCancel}
          />
        </div>
      </div>
    </div>
  );
}
