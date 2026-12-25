import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ArrowDown, ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { translate, useT } from "../i18n";
import type { SlashCommand } from "../slashCommands";
import type { PromptAttachment } from "../attachments";
import { transcriptText, type TranscriptItem } from "../acp/transcript";
import { turnDiffs } from "../acp/turnDiff";
import { DEFAULT_SHORTCUT_COMMANDS } from "../shortcuts/defaults";
import { effectiveBindings } from "../shortcuts/conflicts";
import { ariaBinding, labeledBindingHint } from "../shortcuts/format";
import { useShortcutBindings } from "../shortcuts/store";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";
import { Composer } from "./Composer";
import { SubagentPanel } from "./SubagentPanel";
import { TaskLedger } from "./TaskLedger";
import { CompanionPanel } from "./CompanionPanel";
import { useAppStore } from "../state/store";
import type {
  ComposerHandle,
  ComposerBackend,
  ComposerCollaboration,
  ComposerFanout,
  ComposerMenuAction,
  ComposerMode,
  ComposerModel,
  MentionEntry,
} from "./Composer";
import { DiffView } from "./DiffView";
import { MessageBubble } from "./MessageBubble";
import { ToolCallCard } from "./ToolCallCard";

export interface ChatPaneProps {
  items?: TranscriptItem[];
  notice?: string | null;
  streaming: boolean;
  queued?: number;
  draft?: string;
  attachments?: PromptAttachment[];
  onAttachmentsChange?: (items: PromptAttachment[]) => void;
  chips?: ReactNode;
  mode?: ComposerMode;
  backend?: ComposerBackend;
  fanout?: ComposerFanout;
  collaboration?: ComposerCollaboration;
  model?: ComposerModel;
  menuActions?: ComposerMenuAction[];
  composerRef?: React.Ref<ComposerHandle>;
  searchMentions?: (query: string) => Promise<MentionEntry[]>;
  attachMention?: (entry: MentionEntry) => Promise<PromptAttachment | null>;
  onOpenAttachment?: (attachment: PromptAttachment) => void;
  detailedTools?: boolean;
  onQuote?: (text: string) => void;
  contentWidth?: number | null;
  commands?: SlashCommand[];
  commandsDisabled?: boolean;
  onSideChat?: (question?: string) => void;
  onNewSession?: () => void;
  lastMessage?: string | null;
  history?: string[];
  showThinking?: boolean;
  onDraftChange?: (text: string) => void;
  onSend: (text: string, attachments: PromptAttachment[]) => void;
  onSteer?: (text: string, attachments: PromptAttachment[]) => void;
  onCancel: () => void;
  onSwitchToApprove?: () => void;
  onRegenerate?: () => void;
  onBranch?: (itemId: string) => void;
  onAlwaysAllowTool?: (toolName: string) => void;
  dictation?: { recording: boolean; busy: boolean; message: string | null };
  onToggleDictation?: () => void;
  onPreviewTool?: (port: number) => void;
  onUndoFiles?: () => void;
  readOnly?: boolean;
}

const PARSE_ERROR_MARKER = "The tool call could not be parsed";

/** Registry metadata for the search command; `run` is bound here, to this pane's state. */
const CHAT_FIND_META = DEFAULT_SHORTCUT_COMMANDS.find(
  (command) => command.id === "chat.find",
);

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

const searchTextCache = new WeakMap<TranscriptItem, string>();

function searchText(item: TranscriptItem): string {
  const cached = searchTextCache.get(item);
  if (cached !== undefined) return cached;
  const raw =
    item.kind === "tool"
      ? [item.title, item.output ?? "", ...(item.diffs ?? []).map((diff) => diff.path)].join("\n")
      : transcriptText(item);
  const text = raw.toLowerCase();
  searchTextCache.set(item, text);
  return text;
}

const searchMatchCache = new WeakMap<
  TranscriptItem,
  { query: string; ids: string[] }
>();

function searchMatches(item: TranscriptItem, query: string): string[] {
  const cached = searchMatchCache.get(item);
  if (cached && cached.query === query) return cached.ids;
  const haystack = searchText(item);
  const ids: string[] = [];
  let from = 0;
  while (from <= haystack.length) {
    const at = haystack.indexOf(query, from);
    if (at < 0) break;
    ids.push(item.id);
    from = at + query.length;
  }
  searchMatchCache.set(item, { query, ids });
  return ids;
}

export function ChatPane({
  items: itemsProp,
  notice,
  streaming,
  queued = 0,
  draft,
  attachments,
  onAttachmentsChange,
  chips,
  mode,
  backend,
  fanout,
  collaboration,
  model,
  menuActions,
  composerRef,
  searchMentions,
  attachMention,
  onOpenAttachment,
  detailedTools = false,
  onQuote,
  contentWidth,
  commands,
  commandsDisabled = false,
  onSideChat,
  onNewSession,
  lastMessage: lastMessageProp,
  history: historyProp,
  showThinking = false,
  onDraftChange,
  onSend,
  onSteer,
  onCancel,
  onSwitchToApprove,
  onRegenerate,
  onBranch,
  onAlwaysAllowTool,
  dictation,
  onToggleDictation,
  onPreviewTool,
  onUndoFiles,
  readOnly = false,
}: ChatPaneProps) {
  const t = useT();
  const shortcutBindings = useShortcutBindings();
  // One registry row feeds both this hint and the scope contribution further down.
  const findBindings = CHAT_FIND_META
    ? effectiveBindings(CHAT_FIND_META, shortcutBindings)
    : [];
  const storeItems = useAppStore((state) => state.items);
  const items = useDeferredValue(itemsProp ?? storeItems);
  const lastUser = useMemo(() => {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (item.kind === "user") return item;
    }
    return null;
  }, [items]);
  const derivedLastUser = lastUser?.text ?? null;
  const lastMessage =
    lastMessageProp === undefined ? derivedLastUser : lastMessageProp;
  const historyCache = useRef<{
    user: TranscriptItem | null;
    history: string[];
  } | null>(null);
  const derivedHistory = useMemo(() => {
    if (historyCache.current && historyCache.current.user === lastUser) {
      return historyCache.current.history;
    }
    const history = items
      .filter((item) => item.kind === "user" && item.text.trim())
      .map((item) => (item.kind === "user" ? item.text : ""));
    historyCache.current = { user: lastUser, history };
    return history;
  }, [items, lastUser]);
  const history = historyProp ?? derivedHistory;
  const workspace = useAppStore((state) => state.workspace);
  const degraded = useMemo(() => degradationReason(items), [items]);
  const turn = useMemo(() => turnDiffs(items), [items]);
  const listRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const [pinned, setPinned] = useState(true);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const findMatches = useMemo(() => {
    const query = findQuery.trim().toLowerCase();
    if (!query) return [];
    const matches: string[] = [];
    for (const item of items) {
      const ids = searchMatches(item, query);
      for (const id of ids) matches.push(id);
    }
    return matches;
  }, [items, findQuery]);

  useEffect(() => {
    if (!pinned) return;
    const element = listRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [items, pinned, streaming]);

  useEffect(() => {
    if (!findOpen || findMatches.length === 0) return;
    setFindIndex(0);
    const target = listRef.current?.querySelector(
      `[data-item-id="${findMatches[0]}"]`,
    );
    target?.scrollIntoView?.({ block: "center" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findQuery, findOpen]);

  // Ctrl+F belongs to the dispatcher (FR-013): the pane owns the `chat` scope while it
  // is mounted, and the registry row supplies id, binding and allowInInput.
  useShortcutScope("chat", {
    commands:
      CHAT_FIND_META === undefined
        ? []
        : [
            {
              ...CHAT_FIND_META,
              run: () => {
                setFindOpen(true);
                requestAnimationFrame(() => findInputRef.current?.select());
              },
            },
          ],
  });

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
        <div className="mx-4 mt-3 flex items-center gap-2 rounded-lg border border-border/70 bg-card px-3 py-1.5 shadow-[var(--shadow-raised)]">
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
            aria-label={labeledBindingHint(
              t("在会话中查找"),
              findBindings,
              t("未绑定"),
            )}
            title={labeledBindingHint(
              t("在会话中查找"),
              findBindings,
              t("未绑定"),
            )}
            aria-keyshortcuts={
              findBindings.length > 0
                ? findBindings.map(ariaBinding).join(" ")
                : undefined
            }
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
          className="app-scroll h-full w-full overflow-x-hidden overflow-y-auto"
        >
          <div
            className="mx-auto flex w-full flex-col gap-4 p-5"
            style={
              contentWidth ? { maxWidth: `${contentWidth}px` } : undefined
            }
          >
          {items.map((item) =>
            item.kind === "tool" ? (
              <ToolCallCard
                key={item.id}
                itemId={item.id}
                defaultOpen={detailedTools}
                title={item.title}
                status={item.status}
                output={item.output}
                diffs={item.diffs}
                rawInput={item.rawInput}
                outcome={item.outcome}
                toolName={item.toolName}
                extensionName={item.extensionName}
                toolKind={item.toolKind}
                meta={item.meta}
                subagent={item.subagent}
                onSwitchToApprove={onSwitchToApprove}
                onAlwaysAllow={
                  onAlwaysAllowTool && item.toolName
                    ? () => onAlwaysAllowTool(item.toolName!)
                    : undefined
                }
                onPreview={onPreviewTool}
              />
            ) : (
              <MessageBubble
                key={item.id}
                item={item}
                showThinking={showThinking}
                onQuote={onQuote}
                onRegenerate={
                  onRegenerate &&
                  item.id === items[items.length - 1]?.id &&
                  items[items.length - 1]?.kind === "assistant"
                    ? onRegenerate
                    : undefined
                }
                onBranch={
                  onBranch &&
                  (item.kind === "user" || item.kind === "assistant") &&
                  item.messageId
                    ? onBranch
                    : undefined
                }
              />
            ),
          )}
          </div>
        </div>
        {!pinned ? (
          <button
            type="button"
            aria-label={t("回到底部")}
            title={t("回到底部")}
            onClick={scrollToBottom}
            className="absolute bottom-3 right-4 flex h-8 w-8 items-center justify-center rounded-full border border-border/70 bg-card text-muted-foreground shadow-[var(--shadow-popover)] transition-colors hover:text-foreground"
          >
            <ArrowDown className="h-4 w-4" />
          </button>
        ) : null}
      </div>
      {turn.length ? (
        <details
          style={
            contentWidth ? { maxWidth: `${contentWidth}px` } : undefined
          }
          className="mx-auto mb-2 w-full rounded-md border border-border bg-card text-xs"
        >
          <summary className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 font-medium">
            <span>
              {t("本轮改动 {count} 个文件", { count: turn.length })}
            </span>
            {onUndoFiles ? (
              <button
                type="button"
                onClick={(event) => {
                  event.preventDefault();
                  onUndoFiles();
                }}
                className="rounded border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
              >
                {t("撤销本轮文件")}
              </button>
            ) : null}
          </summary>
          <div className="border-t border-border px-3 py-2">
            {turn.map((diff) => (
              <DiffView key={diff.path} {...diff} />
            ))}
          </div>
        </details>
      ) : null}
      <SubagentPanel
        items={items}
        workspace={workspace}
        revision={items.length}
        onReveal={(itemId) => {
          const target = Array.from(
            document.querySelectorAll<HTMLElement>("[data-item-id]"),
          ).find((element) => element.dataset.itemId === itemId);
          target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
        }}
      />
      <TaskLedger workspace={workspace} revision={items.length} />
      <CompanionPanel
        workspace={workspace}
        revision={items.length}
        onSend={(text) => onSend(text, [])}
      />
      {readOnly ? (
        <p className="mx-auto w-full rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {t("只读连接：可以查看会话，不能发送消息或审批。")}
        </p>
      ) : (
        <Composer
          ref={composerRef}
          streaming={streaming}
          queued={queued}
          value={draft ?? ""}
          initialAttachments={attachments}
          onAttachmentsChange={onAttachmentsChange}
          chips={chips}
          mode={mode}
          backend={backend}
          fanout={fanout}
          collaboration={collaboration}
          model={model}
          menuActions={menuActions}
          dictation={dictation}
          onToggleDictation={onToggleDictation}
          searchMentions={searchMentions}
          attachMention={attachMention}
          onOpenAttachment={onOpenAttachment}
          contentWidth={contentWidth}
          commands={commands}
          commandsDisabled={commandsDisabled}
          onSideChat={onSideChat}
          onNewSession={onNewSession}
          lastMessage={lastMessage}
          history={history}
          onChange={onDraftChange ?? (() => {})}
          onSend={send}
          onSteer={onSteer}
          onCancel={onCancel}
        />
      )}
    </div>
  );
}
