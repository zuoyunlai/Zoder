import {
  Fragment,
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { errorText } from "../errors";
import {
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  CornerDownRight,
  Cpu,
  FileText,
  Folder,
  Hash,
  Image as ImageIcon,
  Paperclip,
  Plus,
  Search,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import { useT, useLanguage } from "../i18n";
import { DictationButton } from "./DictationButton";
import { symbolKindLabel } from "../symbols";
import type { MarkdownSection } from "../markdownSections";
import { useSpellCheckEnabled } from "../preferences";
import { useAppStore } from "../state/store";
import {
  ATTACHMENT_TOKEN_WARN,
  estimateAttachmentTokens,
  fileToAttachment,
  type PromptAttachment,
} from "../attachments";
import {
  hasRemoteSlashCommands,
  localizedCommandDescription,
  type SlashCommand,
} from "../slashCommands";
import { directoryAttachmentSummary } from "../contextChips";
import { effectiveBindings } from "../shortcuts/conflicts";
import { DEFAULT_SHORTCUT_COMMANDS } from "../shortcuts/defaults";
import { ariaBinding, labeledBindingHint } from "../shortcuts/format";
import { useShortcutBindings } from "../shortcuts/store";

/** Resolved once: the stop button's hint is read on every render while streaming. */
const STOP_COMMAND = DEFAULT_SHORTCUT_COMMANDS.find(
  (command) => command.id === "session.stop",
);

export interface ComposerOption {
  value: string;
  label: string;
}

export interface ComposerMode {
  label: string;
  options: ComposerOption[];
  onSelect: (id: string) => void;
}

export interface ComposerBackend {
  value: string;
  label: string;
  options: ComposerOption[];
  onSelect: (value: string) => void;
}

export interface ComposerFanout {
  backends: ComposerOption[];
  selected: string[];
  onChange: (selected: string[]) => void;
  sharedWorkspace: boolean;
  onSharedWorkspaceChange: (shared: boolean) => void;
}

export interface ComposerCollaboration {
  onOpen: () => void;
}

export interface ComposerModel {
  providerLabel: string;
  modelLabel: string;
  providers: ComposerOption[];
  models: ComposerOption[];
  onSelectProvider: (value: string) => void;
  onSelectModel: (value: string) => void;
  effort?: {
    label: string;
    options: ComposerOption[];
    onSelect: (value: string) => void;
  };
}

export interface ComposerMenuAction {
  id: string;
  group: "add" | "command";
  icon: ReactNode;
  label: string;
  hint?: string;
  description?: string;
  onSelect?: () => void;
}

export interface MentionEntry {
  name: string;
  path: string;
  isDir: boolean;
  kind?: "file" | "dir" | "symbol" | "agent" | "section";
  line?: number;
  symbolKind?: string;
  signature?: string;
  description?: string;
  mention?: string;
  section?: MarkdownSection;
}

export interface ComposerProps {
  streaming: boolean;
  queued?: number;
  value: string;
  initialAttachments?: PromptAttachment[];
  onAttachmentsChange?: (items: PromptAttachment[]) => void;
  chips?: ReactNode;
  contentWidth?: number | null;
  commands?: SlashCommand[];
  commandsDisabled?: boolean;
  onSideChat?: (question?: string) => void;
  onNewSession?: () => void;
  lastMessage?: string | null;
  history?: string[];
  mode?: ComposerMode;
  backend?: ComposerBackend;
  fanout?: ComposerFanout;
  collaboration?: ComposerCollaboration;
  model?: ComposerModel;
  menuActions?: ComposerMenuAction[];
  dictation?: { recording: boolean; busy: boolean; message: string | null };
  onToggleDictation?: () => void;
  searchMentions?: (query: string) => Promise<MentionEntry[]>;
  attachMention?: (entry: MentionEntry) => Promise<PromptAttachment | null>;
  onChange: (text: string) => void;
  onSend: (text: string, attachments: PromptAttachment[]) => void;
  onSteer?: (text: string, attachments: PromptAttachment[]) => void;
  onOpenAttachment?: (attachment: PromptAttachment) => void;
  onCancel: () => void;
}

export interface ComposerHandle {
  addAttachments: (attachments: PromptAttachment[]) => void;
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
  {
  streaming,
  queued = 0,
  value,
  initialAttachments,
  onAttachmentsChange,
  chips,
  contentWidth,
  commands = [],
  commandsDisabled = false,
  onSideChat,
  onNewSession,
  lastMessage,
  history = [],
  mode,
  backend,
  fanout,
  collaboration,
  model,
  menuActions = [],
  dictation,
  onToggleDictation,
  searchMentions,
  attachMention,
  onChange,
  onSend,
  onSteer,
  onOpenAttachment,
  onCancel,
}: ComposerProps,
  ref,
) {
  const t = useT();
  const shortcutBindings = useShortcutBindings();
  const stopBindings = STOP_COMMAND
    ? effectiveBindings(STOP_COMMAND, shortcutBindings)
    : [];
  const language = useLanguage();
  const spellCheck = useSpellCheckEnabled();
  const suggestion = useAppStore((state) => state.suggestion);
  const clearSuggestion = useAppStore((state) => state.clearSuggestion);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const menuRootRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState(0);
  const [attachments, setAttachments] = useState<PromptAttachment[]>(
    initialAttachments ?? [],
  );
  useEffect(() => {
    if (!initialAttachments || initialAttachments.length === 0) return;
    setAttachments((previous) =>
      previous.length === 0 ? initialAttachments : previous,
    );
  }, [initialAttachments]);
  useEffect(() => {
    onAttachmentsChange?.(attachments);
  }, [attachments, onAttachmentsChange]);
  const attachmentEpoch = useRef(0);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const MAX_ATTACHMENTS = 20;
  useImperativeHandle(ref, () => ({
    addAttachments(items) {
      const seen = new Set(attachmentsRef.current.map((item) => item.name));
      const additions = items.filter((item) => {
        if (seen.has(item.name)) return false;
        seen.add(item.name);
        return true;
      });
      if (additions.length > MAX_ATTACHMENTS - attachmentsRef.current.length) {
        setAttachmentError(t("附件最多 20 个"));
      } else {
        setAttachmentError(null);
      }
      setAttachments((previous) => {
        const room = MAX_ATTACHMENTS - previous.length;
        return room > 0 ? [...previous, ...additions.slice(0, room)] : previous;
      });
    },
  }), []);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [expandedDirectories, setExpandedDirectories] = useState<Set<string>>(
    () => new Set(),
  );
  const [plusOpen, setPlusOpen] = useState(false);
  const [modeOpen, setModeOpen] = useState(false);
  const [fanoutOpen, setFanoutOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [modelView, setModelView] = useState<
    "root" | "models" | "providers" | "efforts"
  >("root");
  const [modelSearch, setModelSearch] = useState("");
  const mentionSeq = useRef(0);
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [mention, setMention] = useState<{
    query: string;
    start: number;
    end: number;
    items: MentionEntry[];
    loading: boolean;
    selected: number;
  } | null>(null);

  const [slashNotice, setSlashNotice] = useState<{
    kind: "info" | "error";
    text: string;
    params?: Record<string, string | number>;
  } | null>(null);

  const slash = value.startsWith("/") && !/\s/.test(value);
  const query = slash ? value.slice(1).toLowerCase() : "";
  const matches = slash
    ? commands
        .filter((command) => command.name.toLowerCase().startsWith(query))
        .slice(0, 8)
    : [];
  const showMenu = matches.length > 0;
  const showCommandsDisabledHint = commandsDisabled && slash;
  const menusOpen = plusOpen || modeOpen || fanoutOpen || modelOpen;

  useEffect(() => {
    setSelected(0);
  }, [query]);

  useEffect(() => {
    if (!menusOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!menuRootRef.current?.contains(event.target as Node)) {
        setPlusOpen(false);
        setModeOpen(false);
        setFanoutOpen(false);
        setModelOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [menusOpen]);

  useEffect(() => {
    if (!modelOpen) {
      setModelView("root");
      setModelSearch("");
    }
  }, [modelOpen]);

  useEffect(() => {
    if (!mention || !searchMentions) return;
    const seq = ++mentionSeq.current;
    const timer = window.setTimeout(() => {
      void searchMentions(mention.query)
        .then((items) => {
          if (mentionSeq.current !== seq) return;
          setMention((previous) =>
            previous && previous.start === mention.start
              ? { ...previous, items, loading: false }
              : previous,
          );
        })
        .catch(() => {
          if (mentionSeq.current !== seq) return;
          setMention((previous) =>
            previous && previous.start === mention.start
              ? { ...previous, items: [], loading: false }
              : previous,
          );
        });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [mention?.query, mention?.start, searchMentions]);

  function apply(command: SlashCommand) {
    setMention(null);
    setSlashNotice(null);
    const name = command.name.toLowerCase();
    if (name === "help") {
      onChange("");
      setSlashNotice({
        kind: "info",
        text: "可用命令：{commands}",
        params: { commands: commands.map((item) => `/${item.name}`).join(" ") },
      });
      inputRef.current?.focus();
      return;
    }
    if (name === "new") {
      onChange("");
      onNewSession?.();
      return;
    }
    if (name === "side" && onSideChat) {
      onChange("");
      onSideChat();
      inputRef.current?.focus();
      return;
    }
    if (name === "model") {
      onChange("");
      setModelView("models");
      setModelSearch("");
      setModelOpen(true);
      return;
    }
    if (name === "mode") {
      onChange("");
      setModeOpen(true);
      return;
    }
    onChange(`/${command.name} `);
    inputRef.current?.focus();
  }

  function runAction(action: ComposerMenuAction) {
    setPlusOpen(false);
    if (action.id === "permission") {
      setModeOpen(true);
      return;
    }
    if (action.id === "model") {
      setModelOpen(true);
      return;
    }
    action.onSelect?.();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (mention) {
      if (event.key === "Escape") {
        event.preventDefault();
        setMention(null);
        return;
      }
      if (mention.items.length > 0) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setMention((previous) =>
            previous
              ? {
                  ...previous,
                  selected: (previous.selected + 1) % previous.items.length,
                }
              : previous,
          );
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          setMention((previous) =>
            previous
              ? {
                  ...previous,
                  selected:
                    (previous.selected - 1 + previous.items.length) %
                    previous.items.length,
                }
              : previous,
          );
          return;
        }
        if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
          event.preventDefault();
          selectMention(mention.items[mention.selected]);
          return;
        }
      }
    }
    if (
      event.key === "Backspace" &&
      value === "" &&
      attachments.length > 0
    ) {
      event.preventDefault();
      removeAttachment(attachments[attachments.length - 1].id);
      return;
    }
    if (
      event.key === "ArrowUp" &&
      (!value || historyIndex !== null) &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      const entries =
        history.length > 0 ? history : lastMessage ? [lastMessage] : [];
      if (entries.length > 0) {
        event.preventDefault();
        const next =
          historyIndex === null
            ? entries.length - 1
            : Math.max(0, historyIndex - 1);
        setHistoryIndex(next);
        onChange(entries[next]);
        return;
      }
    }
    if (event.key === "ArrowDown" && historyIndex !== null) {
      const entries =
        history.length > 0 ? history : lastMessage ? [lastMessage] : [];
      event.preventDefault();
      const next = historyIndex + 1;
      if (next >= entries.length) {
        setHistoryIndex(null);
        onChange("");
      } else {
        setHistoryIndex(next);
        onChange(entries[next]);
      }
      return;
    }
    if (showMenu) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSelected((previous) => (previous + 1) % matches.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSelected(
          (previous) => (previous - 1 + matches.length) % matches.length,
        );
        return;
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        apply(matches[selected]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        onChange("");
        return;
      }
    }
    if (suggestion && !value && !showMenu) {
      if (event.key === "Tab" && !event.shiftKey) {
        event.preventDefault();
        onChange(suggestion);
        clearSuggestion();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        clearSuggestion();
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  }

  useEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
  }, [value]);

  async function addFiles(files: FileList | File[]) {
    const incoming = Array.from(files);
    if (incoming.length === 0) return;
    setAttachmentError(null);
    const added: PromptAttachment[] = [];
    for (const file of incoming) {
      try {
        added.push(await fileToAttachment(file));
      } catch (error) {
        setAttachmentError(
          errorText(error),
        );
      }
    }
    if (added.length > 0) {
      if (added.length > MAX_ATTACHMENTS - attachmentsRef.current.length) {
        setAttachmentError(t("附件最多 20 个"));
      }
      setAttachments((previous) => {
        const room = MAX_ATTACHMENTS - previous.length;
        return room > 0 ? [...previous, ...added.slice(0, room)] : previous;
      });
    }
  }

  function removeAttachment(id: string) {
    setAttachments((previous) => previous.filter((item) => item.id !== id));
  }

  function updateMention(text: string, caret: number) {
    if (!searchMentions) {
      setMention(null);
      return;
    }
    const before = text.slice(0, caret);
    const match = /(^|\s)@([^\s]*)$/.exec(before);
    if (!match) {
      setMention(null);
      return;
    }
    const query = match[2];
    const start = caret - query.length - 1;
    setMention((previous) => {
      if (
        previous &&
        previous.start === start &&
        previous.query === query
      ) {
        return previous.end === caret ? previous : { ...previous, end: caret };
      }
      return {
        query,
        start,
        end: caret,
        items: previous && previous.start === start ? previous.items : [],
        loading: true,
        selected: 0,
      };
    });
  }

  function selectMention(entry: MentionEntry) {
    if (!mention) return;
    const before = value.slice(0, mention.start);
    const after = value.slice(mention.end);
    const insert =
      entry.kind === "symbol"
        ? `@${entry.path}:${entry.line ?? 1} `
        : entry.kind === "agent"
          ? `${entry.mention ?? `@${entry.name}`} `
          : entry.kind === "section"
            ? `@${entry.path}#${entry.section?.title ?? ""} `
            : `@${entry.path}${entry.isDir ? "/" : ""} `;
    onChange(`${before}${insert}${after}`);
    setMention(null);
    if (attachMention && entry.kind !== "agent") {
      const epoch = attachmentEpoch.current;
      void attachMention(entry)
        .then((attachment) => {
          if (!attachment || epoch !== attachmentEpoch.current) return;
          setAttachments((previous) => {
            if (previous.some((item) => item.name === attachment.name)) {
              return previous;
            }
            if (previous.length >= MAX_ATTACHMENTS) {
              setAttachmentError(t("附件最多 20 个"));
              return previous;
            }
            return [...previous, attachment];
          });
        })
        .catch((error) => {
          setAttachmentError(
            errorText(error),
          );
        });
    }
    requestAnimationFrame(() => {
      const caret = before.length + insert.length;
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(caret, caret);
    });
  }

  function handlePaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    void addFiles(files);
  }

  function unknownSlashCommand(text: string): string | null {
    const match = /^\/([^\s]+)/.exec(text);
    if (!match) return null;
    const name = match[1].toLowerCase();
    if (!/^[a-z][a-z0-9_.-]*$/.test(name)) return null;
    if (!hasRemoteSlashCommands(commands)) return null;
    if (name === "summarize") return null;
    return commands.some((command) => command.name.toLowerCase() === name)
      ? null
      : name;
  }

  function submit() {
    const text = value.trim();
    setHistoryIndex(null);
    if (!text && attachments.length === 0) return;
    const side = /^\/side(?:\s+([\s\S]*))?$/i.exec(text);
    if (side && onSideChat) {
      setMention(null);
      setSlashNotice(null);
      onChange("");
      clearSuggestion();
      onSideChat(side[1]?.trim() || undefined);
      return;
    }
    const unknown = unknownSlashCommand(text);
    if (unknown) {
      setMention(null);
      setSlashNotice({
        kind: "error",
        text: "未知命令：/{name}",
        params: { name: unknown },
      });
      return;
    }
    setMention(null);
    setSlashNotice(null);
    attachmentEpoch.current += 1;
    onSend(text, attachments);
    clearSuggestion();
    onChange("");
    setAttachments([]);
    setAttachmentError(null);
  }

  function submitSteer() {
    const text = value.trim();
    setHistoryIndex(null);
    if ((!text && attachments.length === 0) || !onSteer) return;
    setMention(null);
    attachmentEpoch.current += 1;
    onSteer(text, attachments);
    onChange("");
    setAttachments([]);
    setAttachmentError(null);
  }

  const addActions = menuActions.filter((item) => item.group === "add");
  const commandActions = menuActions.filter(
    (item) => item.group === "command",
  );
  const filteredModels = model
    ? model.models.filter((item) =>
        item.label.toLowerCase().includes(modelSearch.trim().toLowerCase()),
      )
    : [];
  const filteredProviders = model
    ? model.providers.filter((item) =>
        item.label.toLowerCase().includes(modelSearch.trim().toLowerCase()),
      )
    : [];

  return (
    <div
      className="px-3 pb-3 pt-1"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
        }
      }}
      onDrop={(event) => {
        if (event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        void addFiles(event.dataTransfer.files);
      }}
    >
      <div
        className="mx-auto w-full min-w-0 max-w-full"
        style={contentWidth ? { maxWidth: `${contentWidth}px` } : undefined}
      >
        <div
          ref={menuRootRef}
          className="@container relative rounded-[calc(var(--radius)+0.25rem)] border border-border/80 bg-card shadow-[var(--shadow-raised)] transition-[border-color,box-shadow] focus-within:border-primary/40 focus-within:ring-4 focus-within:ring-primary/10"
        >
          {showCommandsDisabledHint ? (
            <p
              role="status"
              className="app-popover absolute bottom-full left-0 z-30 mb-2 w-full rounded-xl px-3 py-2 text-xs text-muted-foreground"
            >
              {t("斜杠命令补全已关闭，可在 设置 → Agent 中开启。")}
            </p>
          ) : null}

          {showMenu ? (
            <ul
              role="listbox"
              aria-label={t("斜杠命令")}
              className="app-popover absolute bottom-full left-0 z-30 mb-2 max-h-64 w-full overflow-y-auto rounded-xl py-1"
            >
              {matches.map((command, index) => (
                <li
                  key={command.name}
                  role="option"
                  aria-selected={index === selected}
                >
                  <button
                    type="button"
                    onMouseDown={(event) => {
                      event.preventDefault();
                      apply(command);
                    }}
                    onMouseEnter={() => setSelected(index)}
                    className={`flex w-full items-start gap-2 px-3 py-1.5 text-left text-sm ${
                      index === selected ? "bg-accent" : "hover:bg-accent"
                    }`}
                  >
                    <code className="shrink-0 font-mono text-xs">
                      /{command.name}
                    </code>
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                      {localizedCommandDescription(command, language)}
                    </span>
                    {command.inputHint ? (
                      <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                        {command.inputHint}
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {mention ? (
            <div className="app-popover absolute bottom-full left-0 z-30 mb-2 w-[min(560px,100%)] overflow-hidden rounded-xl">
              <p className="px-3 pb-1 pt-2 text-[11px] text-muted-foreground">
                {mention.loading
                  ? t("搜索中…")
                  : t("找到 {count} 项", { count: mention.items.length })}
              </p>
              <div className="max-h-40 overflow-y-auto py-1">
                {!mention.loading && mention.items.length === 0 ? (
                  <p className="px-3 py-2 text-xs text-muted-foreground">
                    {mention.query.includes("#")
                      ? t("没有匹配的标题")
                      : t("未找到文件")}
                  </p>
                ) : (
                  mention.items.map((item, index) => {
                    const previous =
                      index > 0 ? mention.items[index - 1] : null;
                    const showSymbolGroup =
                      item.kind === "symbol" &&
                      (!previous ||
                        previous.kind !== "symbol" ||
                        previous.path !== item.path);
                    return (
                    <Fragment key={`${item.path}-${item.isDir}-${item.line ?? ""}-${item.name}`}>
                    {showSymbolGroup ? (
                      <div
                        data-testid="mention-symbol-group"
                        className="px-3 pb-0.5 pt-1.5 text-[10px] font-medium text-muted-foreground"
                      >
                        {item.path}
                      </div>
                    ) : null}
                    <button
                      type="button"
                      title={item.kind === "symbol" ? item.signature : undefined}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        selectMention(item);
                      }}
                      onMouseEnter={() =>
                        setMention((previous) =>
                          previous ? { ...previous, selected: index } : previous,
                        )
                      }
                      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${
                        index === mention.selected ? "bg-accent" : "hover:bg-accent"
                      }`}
                    >
                      {item.kind === "agent" ? (
                        <Bot className="h-4 w-4 shrink-0 text-primary" />
                      ) : item.kind === "symbol" || item.kind === "section" ? (
                        <Hash className="h-4 w-4 shrink-0 text-primary" />
                      ) : item.isDir ? (
                        <Folder className="h-4 w-4 shrink-0 text-amber-500" />
                      ) : (
                        <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">{item.name}</span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {item.kind === "agent"
                            ? item.description || item.path
                            : item.kind === "section"
                              ? `${item.path}:${item.line ?? 1} · ${item.section?.label ?? item.name}`
                              : item.kind === "symbol"
                                ? `${item.path}:${item.line ?? 1} · ${t(
                                    symbolKindLabel(item.symbolKind ?? "symbol"),
                                  )}`
                                : item.path}
                        </span>
                      </span>
                    </button>
                    </Fragment>
                    );
                  })
                )}
              </div>
            </div>
          ) : null}

          {queued > 0 ? (
            <p
              data-testid="composer-queued"
              className="px-3 pt-2 text-[11px] text-muted-foreground"
            >
              {t("已排队 {count} 条，本轮结束后发送", { count: queued })}
            </p>
          ) : null}

          {attachments.length > 0 || attachmentError ? (
            <div className="flex flex-wrap items-center gap-1.5 px-3 pt-3">
              {attachments.map((attachment) => {
                const tokens = estimateAttachmentTokens(attachment);
                const directory =
                  attachment.kind === "text"
                    ? directoryAttachmentSummary(attachment.text ?? "")
                    : null;
                const expanded = expandedDirectories.has(attachment.id);
                return (
                <span
                  key={attachment.id}
                  className="flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-1 text-xs"
                >
                  {attachment.kind === "image" && attachment.dataUrl ? (
                    <img
                      src={attachment.dataUrl}
                      alt={attachment.name}
                      className="h-5 w-5 rounded object-cover"
                    />
                  ) : attachment.kind === "image" ? (
                    <ImageIcon className="h-3.5 w-3.5 text-muted-foreground" />
                  ) : (
                    <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                  )}
                  {onOpenAttachment ? (
                    <button
                      type="button"
                      onClick={() => onOpenAttachment(attachment)}
                      className="max-w-48 truncate hover:text-foreground"
                    >
                      {attachment.name}
                    </button>
                  ) : (
                    <span className="max-w-48 truncate">
                      {attachment.name}
                    </span>
                  )}
                  {directory ? (
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-label={
                        expanded
                          ? t("收起目录预览")
                          : t("预览目录 {count} 项", {
                              count: directory.count,
                            })
                      }
                      onClick={() =>
                        setExpandedDirectories((previous) => {
                          const next = new Set(previous);
                          if (next.has(attachment.id)) {
                            next.delete(attachment.id);
                          } else {
                            next.add(attachment.id);
                          }
                          return next;
                        })
                      }
                      className="flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 text-muted-foreground hover:text-foreground"
                    >
                      <ChevronDown
                        className={`h-3 w-3 ${expanded ? "" : "-rotate-90"}`}
                      />
                      {t("{count} 项", { count: directory.count })}
                    </button>
                  ) : null}
                  {tokens > 0 ? (
                    <span
                      className={
                        tokens >= ATTACHMENT_TOKEN_WARN
                          ? "shrink-0 text-amber-600 dark:text-amber-400"
                          : "shrink-0 text-muted-foreground"
                      }
                    >
                      {t("约 {count} tokens", {
                        count: tokens.toLocaleString(),
                      })}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    aria-label={t("移除附件 {name}", {
                      name: attachment.name,
                    })}
                    onClick={() => removeAttachment(attachment.id)}
                    className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
                );
              })}
              {attachmentError ? (
                <span role="alert" className="text-xs text-destructive">
                  {t(attachmentError)}
                </span>
              ) : null}
            </div>
          ) : null}

          {expandedDirectories.size > 0 ? (
            <div className="space-y-1 px-3 pt-1">
              {attachments.map((attachment) => {
                if (!expandedDirectories.has(attachment.id)) return null;
                const directory = directoryAttachmentSummary(
                  attachment.text ?? "",
                );
                if (!directory) return null;
                return (
                  <div
                    key={attachment.id}
                    data-testid="directory-preview"
                    className="rounded-md border border-border bg-muted/30 px-2 py-1 text-[11px]"
                  >
                    <div className="text-muted-foreground">
                      {attachment.name} ·{" "}
                      {t("{count} 项", { count: directory.count })}
                    </div>
                    <ul className="mt-1 space-y-0.5 font-mono">
                      {directory.preview.map((entry, index) => (
                        <li key={`${entry}-${index}`} className="truncate">
                          {entry}
                        </li>
                      ))}
                      {directory.hidden > 0 ? (
                        <li className="text-muted-foreground">
                          {t("还有 {count} 项", {
                            count: directory.hidden,
                          })}
                        </li>
                      ) : null}
                    </ul>
                  </div>
                );
              })}
            </div>
          ) : null}

          {slashNotice ? (
            <p
              role={slashNotice.kind === "error" ? "alert" : "status"}
              className={`px-3 pt-2 text-xs ${
                slashNotice.kind === "error"
                  ? "text-destructive"
                  : "text-muted-foreground"
              }`}
            >
              {t(slashNotice.text, slashNotice.params)}
            </p>
          ) : null}

          {suggestion && !value && !streaming ? (
            <div
              data-testid="next-question-suggestion"
              className="flex items-center gap-2 px-3 pt-2 text-xs text-muted-foreground"
            >
              <span className="min-w-0 flex-1 truncate">
                {t("建议：{text}", { text: suggestion })}
              </span>
              <span className="shrink-0 text-[10px]">
                {t("Tab 采用 · Esc 忽略")}
              </span>
            </div>
          ) : null}

          <textarea
            ref={inputRef}
            value={value}
            onChange={(event) => {
              setHistoryIndex(null);
              setSlashNotice(null);
              onChange(event.target.value);
              updateMention(
                event.target.value,
                event.target.selectionStart ?? event.target.value.length,
              );
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onBlur={() => setMention(null)}
            rows={3}
            spellCheck={spellCheck}
            placeholder={
              streaming
                ? t("输入消息，本轮结束后发送")
                : t("发送消息，/ 调用指令")
            }
            className="max-h-52 w-full resize-none bg-transparent px-3 py-3 text-sm outline-none placeholder:text-muted-foreground/70"
          />

          <div className="flex flex-wrap items-center gap-1 border-t border-border/70 px-2 py-1.5">
            <div className="relative">
              <button
                type="button"
                aria-label={t("添加")}
                title={t("添加")}
                onClick={() => {
                  setPlusOpen((open) => !open);
                  setModeOpen(false);
                  setFanoutOpen(false);
                  setModelOpen(false);
                }}
                className="flex h-8 w-8 items-center justify-center rounded-full border border-border/70 bg-background/60 text-muted-foreground transition-colors hover:border-primary/40 hover:bg-accent hover:text-foreground"
              >
                <Plus className="h-4 w-4" />
              </button>
              {plusOpen ? (
                <div className="app-popover absolute bottom-full left-0 z-30 mb-2 w-[min(380px,calc(100vw-2rem))] overflow-hidden rounded-xl">
                  <div className="max-h-[22rem] overflow-y-auto py-1">
                    <p className="px-3 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                      {t("添加")}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setPlusOpen(false);
                        fileInputRef.current?.click();
                      }}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent"
                    >
                      <Paperclip className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="text-sm">{t("文件")}</span>
                        <span className="text-xs text-muted-foreground">
                          file
                        </span>
                      </span>
                      <span className="ml-auto max-w-[55%] truncate text-right text-xs text-muted-foreground">
                        {t("添加图片或文本文件")}
                      </span>
                    </button>
                    {addActions.map((action) => (
                      <button
                        key={action.id}
                        type="button"
                        onClick={() => runAction(action)}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent"
                      >
                        <span className="shrink-0 text-muted-foreground">
                          {action.icon}
                        </span>
                        <span className="flex min-w-0 items-baseline gap-2">
                          <span className="text-sm">{action.label}</span>
                          {action.hint ? (
                            <span className="text-xs text-muted-foreground">
                              {action.hint}
                            </span>
                          ) : null}
                        </span>
                        {action.description ? (
                          <span className="ml-auto max-w-[55%] truncate text-right text-xs text-muted-foreground">
                            {action.description}
                          </span>
                        ) : null}
                      </button>
                    ))}
                    <p className="px-3 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                      {t("命令")}
                    </p>
                    {commandActions.map((action) => (
                      <button
                        key={action.id}
                        type="button"
                        onClick={() => runAction(action)}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent"
                      >
                        <span className="shrink-0 text-muted-foreground">
                          {action.icon}
                        </span>
                        <span className="flex min-w-0 items-baseline gap-2">
                          <span className="text-sm">{action.label}</span>
                          {action.hint ? (
                            <span className="text-xs text-muted-foreground">
                              {action.hint}
                            </span>
                          ) : null}
                        </span>
                        {action.description ? (
                          <span className="ml-auto max-w-[55%] truncate text-right text-xs text-muted-foreground">
                            {action.description}
                          </span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>

            <input
              ref={fileInputRef}
              data-testid="composer-file-input"
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                void addFiles(event.target.files ?? []);
                event.target.value = "";
              }}
            />

            <div className="flex min-w-[90px] flex-1 items-center gap-1">
              {chips}
            </div>

            <div className="ml-auto flex shrink-0 items-center gap-1">
              {backend ? (
                <select
                  aria-label={t("后端")}
                  title={t("后端")}
                  value={backend.value}
                  onChange={(event) => backend.onSelect(event.target.value)}
                  className="max-w-32 rounded-md border border-border bg-background px-1.5 py-1 text-xs text-muted-foreground"
                >
                  {backend.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : null}
              {collaboration ? (
                <button
                  type="button"
                  aria-label={t("协作模板")}
                  onClick={collaboration.onOpen}
                  className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  {t("协作模板")}
                </button>
              ) : null}
              {fanout ? (
                <div
                  className="relative"
                  onMouseLeave={() => setFanoutOpen(false)}
                >
                  <button
                    type="button"
                    aria-label={t("并行扇出后端")}
                    aria-expanded={fanoutOpen}
                    onClick={() => {
                      setFanoutOpen((open) => !open);
                      setPlusOpen(false);
                      setModeOpen(false);
                      setModelOpen(false);
                    }}
                    className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <span>
                      {fanout.selected.length > 0
                        ? t("并行 {count}", { count: fanout.selected.length })
                        : t("并行")}
                    </span>
                    <ChevronDown className="h-3 w-3" />
                  </button>
                  {fanoutOpen ? (
                    <div className="absolute bottom-full right-0 z-30 pb-2">
                      <div className="app-popover w-56 rounded-lg p-2 text-xs">
                        <p className="mb-1 font-medium">{t("并行扇出后端")}</p>
                        {fanout.backends.map((option) => {
                          const checked = fanout.selected.includes(option.value);
                          return (
                            <label key={option.value} className="flex items-center gap-1.5 py-0.5">
                              <input
                                type="checkbox"
                                aria-label={option.label}
                                checked={checked}
                                onChange={() =>
                                  fanout.onChange(
                                    checked
                                      ? fanout.selected.filter((id) => id !== option.value)
                                      : [...fanout.selected, option.value],
                                  )
                                }
                              />
                              <span>{option.label}</span>
                            </label>
                          );
                        })}
                        <label className="mt-1 flex items-center gap-1.5 border-t border-border pt-1">
                          <input
                            type="checkbox"
                            aria-label={t("共享同一工作区")}
                            checked={fanout.sharedWorkspace}
                            onChange={(event) =>
                              fanout.onSharedWorkspaceChange(event.target.checked)
                            }
                          />
                          <span>{t("共享同一工作区")}</span>
                        </label>
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          {fanout.sharedWorkspace
                            ? t("共享工作区会有并发修改风险。")
                            : t("默认每个后端使用独立 worktree。")}
                        </p>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {mode ? (
                <div className="relative">
                  <button
                    type="button"
                    aria-label={t("模式")}
                    onClick={() => {
                      setModeOpen((open) => !open);
                      setPlusOpen(false);
                      setFanoutOpen(false);
                      setModelOpen(false);
                    }}
                    className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span className="hidden max-w-20 truncate @min-[420px]:inline">{mode.label}</span>
                    <ChevronDown className="h-3 w-3" />
                  </button>
                  {modeOpen ? (
                    <div className="app-popover absolute bottom-full right-0 z-30 mb-2 w-40 rounded-lg p-1">
                      {mode.options.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          onClick={() => {
                            mode.onSelect(option.value);
                            setModeOpen(false);
                          }}
                          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent"
                        >
                          <span className="flex-1 truncate">{option.label}</span>
                          {option.label === mode.label ? (
                            <Check className="h-3.5 w-3.5" />
                          ) : null}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {model ? (
                <div className="relative">
                  <button
                    type="button"
                    aria-label={t("模型")}
                    title={
                      model.providerLabel
                        ? `${model.providerLabel}/${model.modelLabel}`
                        : model.modelLabel
                    }
                    onClick={() => {
                      setModelOpen((open) => !open);
                      setPlusOpen(false);
                      setModeOpen(false);
                      setFanoutOpen(false);
                    }}
                    className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <Cpu className="h-3.5 w-3.5" />
                    <span className="hidden max-w-24 truncate @min-[480px]:inline @min-[560px]:max-w-36">
                      {model.providerLabel
                        ? `${model.providerLabel}/${model.modelLabel}`
                        : model.modelLabel}
                    </span>
                    <ChevronDown className="h-3 w-3" />
                  </button>
                  {modelOpen ? (
                    <div className="app-popover absolute bottom-full right-0 z-30 mb-2 w-72 overflow-hidden rounded-xl">
                      {modelView === "root" ? (
                        <div className="py-1">
                          <button
                            type="button"
                            onClick={() => {
                              setModelView("models");
                              setModelSearch("");
                            }}
                            className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent"
                          >
                            <span className="text-sm">{t("模型")}</span>
                            <span className="ml-auto max-w-44 truncate text-xs text-muted-foreground">
                              {model.modelLabel}
                            </span>
                            <ChevronDown className="h-3.5 w-3.5 -rotate-90 text-muted-foreground" />
                          </button>
                          {model.effort ? (
                            <button
                              type="button"
                              onClick={() => {
                                setModelView("efforts");
                                setModelSearch("");
                              }}
                              className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent"
                            >
                              <span className="text-sm">{t("推理等级")}</span>
                              <span className="ml-auto max-w-44 truncate text-xs text-muted-foreground">
                                {model.effort.label}
                              </span>
                              <ChevronDown className="h-3.5 w-3.5 -rotate-90 text-muted-foreground" />
                            </button>
                          ) : null}
                          {model.providers.length > 0 ? (
                            <button
                              type="button"
                              onClick={() => {
                                setModelView("providers");
                                setModelSearch("");
                              }}
                              className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent"
                            >
                              <span className="text-sm">{t("厂商")}</span>
                              <span className="ml-auto max-w-44 truncate text-xs text-muted-foreground">
                                {model.providerLabel}
                              </span>
                              <ChevronDown className="h-3.5 w-3.5 -rotate-90 text-muted-foreground" />
                            </button>
                          ) : null}
                        </div>
                      ) : (
                        <div>
                          <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
                            <button
                              type="button"
                              aria-label={t("返回")}
                              onClick={() => setModelView("root")}
                              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                            >
                              <ChevronLeft className="h-3.5 w-3.5" />
                            </button>
                            {modelView === "efforts" ? (
                              <span className="flex-1 px-1 text-xs font-medium">
                                {t("推理等级")}
                              </span>
                            ) : (
                              <div className="relative flex-1">
                                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                                <input
                                  autoFocus
                                  value={modelSearch}
                                  onChange={(event) =>
                                    setModelSearch(event.target.value)
                                  }
                                  placeholder={
                                    modelView === "models"
                                      ? t("搜索模型…")
                                      : t("搜索厂商…")
                                  }
                                  aria-label={
                                    modelView === "models"
                                      ? t("搜索模型…")
                                      : t("搜索厂商…")
                                  }
                                  className="w-full rounded-md border border-input bg-background py-1 pl-7 pr-2 text-xs outline-none"
                                />
                              </div>
                            )}
                          </div>
                          <div className="max-h-64 overflow-y-auto py-1">
                            {modelView === "efforts" ? (
                              model.effort
                                ? model.effort.options.map((option) => (
                                    <button
                                      key={option.value}
                                      type="button"
                                      onClick={() => {
                                        model.effort?.onSelect(option.value);
                                        setModelOpen(false);
                                      }}
                                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent"
                                    >
                                      <span className="flex-1 truncate">
                                        {option.label}
                                      </span>
                                      {option.label === model.effort?.label ? (
                                        <Check className="h-3.5 w-3.5" />
                                      ) : null}
                                    </button>
                                  ))
                                : null
                            ) : modelView === "models" ? (
                              filteredModels.length > 0 ? (
                                <>
                                  {model.providerLabel ? (
                                    <p className="px-3 pb-1 pt-2 text-[11px] font-semibold text-muted-foreground">
                                      {model.providerLabel}
                                    </p>
                                  ) : null}
                                  {filteredModels.map((option) => (
                                  <button
                                    key={option.value}
                                    type="button"
                                    onClick={() => {
                                      model.onSelectModel(option.value);
                                      setModelOpen(false);
                                    }}
                                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent"
                                  >
                                    <span className="flex-1 truncate">
                                      {option.label}
                                    </span>
                                    {option.label === model.modelLabel ? (
                                      <Check className="h-3.5 w-3.5" />
                                    ) : null}
                                  </button>
                                  ))}
                                </>
                              ) : (
                                <p className="px-3 py-2 text-xs text-muted-foreground">
                                  {t("未找到模型")}
                                </p>
                              )
                            ) : filteredProviders.length > 0 ? (
                              filteredProviders.map((option) => (
                                <button
                                  key={option.value}
                                  type="button"
                                  onClick={() => {
                                    model.onSelectProvider(option.value);
                                    setModelView("models");
                                    setModelSearch("");
                                  }}
                                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent"
                                >
                                  <span className="flex-1 truncate">
                                    {option.label}
                                  </span>
                                  {option.label === model.providerLabel ? (
                                    <Check className="h-3.5 w-3.5" />
                                  ) : null}
                                </button>
                              ))
                            ) : (
                              <p className="px-3 py-2 text-xs text-muted-foreground">
                                {t("未找到厂商")}
                              </p>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {dictation && onToggleDictation ? (
                <DictationButton
                  {...dictation}
                  onToggle={onToggleDictation}
                />
              ) : null}
              {streaming ? (
                <>
                  {onSteer && (value.trim() || attachments.length > 0) ? (
                    <button
                      type="button"
                      data-testid="composer-steer"
                      aria-label={t("插话")}
                      title={t("插话")}
                      onClick={submitSteer}
                      className="ml-1 flex h-8 w-8 items-center justify-center rounded-full border border-border/70 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <CornerDownRight className="h-4 w-4" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-label={labeledBindingHint(
                      t("停止"),
                      stopBindings,
                      t("未绑定"),
                    )}
                    title={labeledBindingHint(
                      t("停止"),
                      stopBindings,
                      t("未绑定"),
                    )}
                    aria-keyshortcuts={
                      stopBindings.length > 0
                        ? stopBindings.map(ariaBinding).join(" ")
                        : undefined
                    }
                    onClick={onCancel}
                    className="ml-1 flex h-8 w-8 items-center justify-center rounded-full bg-muted text-foreground hover:bg-accent/80"
                  >
                    <Square className="h-3.5 w-3.5" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  aria-label={t("发送")}
                  title={t("发送")}
                  onClick={submit}
                  disabled={!value.trim() && attachments.length === 0}
                  className="ml-1 flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm transition-[filter] hover:brightness-110 disabled:opacity-40"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
