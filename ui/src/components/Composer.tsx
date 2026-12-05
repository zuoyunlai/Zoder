import { useEffect, useRef, useState, type ReactNode } from "react";
import { Send, Square } from "lucide-react";
import { useT, useLanguage } from "../i18n";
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
  onSend: (text: string) => void;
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
  const [selected, setSelected] = useState(0);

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

  function submit() {
    const text = value.trim();
    if (!text || streaming) return;
    onSend(text);
    onChange("");
  }

  return (
    <div className="border-t border-border p-3">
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
      <textarea
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        rows={3}
        placeholder={t("输入消息，Enter 发送")}
        className="max-h-52 w-full resize-none overflow-y-auto rounded-md border border-input bg-background p-3 text-sm"
      />
      </div>
      <div className="mt-2 flex items-end justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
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
            disabled={!value.trim()}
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
