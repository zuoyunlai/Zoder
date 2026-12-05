import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  FileText,
  Image as ImageIcon,
  Paperclip,
  Send,
  Square,
  X,
} from "lucide-react";
import { useT, useLanguage } from "../i18n";
import {
  fileToAttachment,
  type PromptAttachment,
} from "../attachments";
import {
  localizedCommandDescription,
  type SlashCommand,
} from "../slashCommands";

export interface ComposerProps {
  streaming: boolean;
  value: string;
  toolbar?: ReactNode;
  contentWidth?: number | null;
  commands?: SlashCommand[];
  lastMessage?: string | null;
  onChange: (text: string) => void;
  onSend: (text: string, attachments: PromptAttachment[]) => void;
  onCancel: () => void;
}

export function Composer({
  streaming,
  value,
  toolbar,
  contentWidth,
  commands = [],
  lastMessage,
  onChange,
  onSend,
  onCancel,
}: ComposerProps) {
  const t = useT();
  const language = useLanguage();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState(0);
  const [attachments, setAttachments] = useState<PromptAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);

  const slash = value.startsWith("/") && !/\s/.test(value);
  const query = slash ? value.slice(1).toLowerCase() : "";
  const matches = slash
    ? commands
        .filter((command) => command.name.toLowerCase().startsWith(query))
        .slice(0, 8)
    : [];
  const showMenu = matches.length > 0;

  useEffect(() => {
    setSelected(0);
  }, [query]);

  function apply(command: SlashCommand) {
    onChange(`/${command.name} `);
    inputRef.current?.focus();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "ArrowUp" &&
      !value &&
      lastMessage &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      onChange(lastMessage);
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
      if (event.key === "Enter" || event.key === "Tab") {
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
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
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
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    if (added.length > 0) {
      setAttachments((previous) => [...previous, ...added]);
    }
  }

  function removeAttachment(id: string) {
    setAttachments((previous) => previous.filter((item) => item.id !== id));
  }

  function handlePaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    void addFiles(files);
  }

  function submit() {
    const text = value.trim();
    if ((!text && attachments.length === 0) || streaming) return;
    onSend(text, attachments);
    onChange("");
    setAttachments([]);
    setAttachmentError(null);
  }

  return (
    <div
      className="border-t border-border p-3"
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
        className="mx-auto w-full"
        style={contentWidth ? { maxWidth: `${contentWidth}px` } : undefined}
      >
      <div className="relative">
      {showMenu ? (
        <ul
          role="listbox"
          aria-label={t("斜杠命令")}
          className="absolute bottom-full left-0 z-20 mb-1 max-h-64 w-full overflow-y-auto rounded-md border border-border bg-card py-1 shadow-lg"
        >
          {matches.map((command, index) => (
            <li key={command.name} role="option" aria-selected={index === selected}>
              <button
                type="button"
                onMouseDown={(event) => {
                  event.preventDefault();
                  apply(command);
                }}
                onMouseEnter={() => setSelected(index)}
                className={`flex w-full items-start gap-2 px-3 py-1.5 text-left text-sm ${
                  index === selected ? "bg-accent" : "hover:bg-muted"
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
      {attachments.length > 0 || attachmentError ? (
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          {attachments.map((attachment) => (
            <span
              key={attachment.id}
              className="flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-1 text-xs"
            >
              {attachment.kind === "image" ? (
                <ImageIcon className="h-3.5 w-3.5 text-muted-foreground" />
              ) : (
                <FileText className="h-3.5 w-3.5 text-muted-foreground" />
              )}
              <span className="max-w-48 truncate">{attachment.name}</span>
              <button
                type="button"
                aria-label={t("移除附件 {name}", { name: attachment.name })}
                onClick={() => removeAttachment(attachment.id)}
                className="rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          {attachmentError ? (
            <span role="alert" className="text-xs text-destructive">
              {t(attachmentError)}
            </span>
          ) : null}
        </div>
      ) : null}
      <textarea
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        rows={3}
        placeholder={t("输入消息，Enter 发送")}
        className="max-h-52 w-full resize-none overflow-y-auto rounded-md border border-input bg-background p-3 text-sm"
      />
      </div>
      <div className="mt-2 flex items-end justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-label={t("添加附件")}
            title={t("添加附件")}
            onClick={() => fileInputRef.current?.click()}
            className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Paperclip className="h-4 w-4" />
          </button>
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
          {toolbar}
        </div>
        <div className="flex shrink-0 items-center gap-1">
        {streaming ? (
          <button
            type="button"
            onClick={onCancel}
            className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm"
          >
            <Square className="h-3.5 w-3.5" />
            {t("停止")}
          </button>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={!value.trim() && attachments.length === 0}
            className="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            {t("发送")}
          </button>
        )}
        </div>
      </div>
      </div>
    </div>
  );
}
