import { useEffect, useRef, type ReactNode } from "react";
import { Send, Square } from "lucide-react";
import { useT } from "../i18n";

export interface ComposerProps {
  streaming: boolean;
  value: string;
  toolbar?: ReactNode;
  contentWidth?: number | null;
  onChange: (text: string) => void;
  onSend: (text: string) => void;
  onCancel: () => void;
}

export function Composer({
  streaming,
  value,
  toolbar,
  contentWidth,
  onChange,
  onSend,
  onCancel,
}: ComposerProps) {
  const t = useT();
  const inputRef = useRef<HTMLTextAreaElement>(null);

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
      <textarea
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            submit();
          }
        }}
        rows={3}
        placeholder={t("输入消息，Enter 发送")}
        className="max-h-52 w-full resize-none overflow-y-auto rounded-md border border-input bg-background p-3 text-sm"
      />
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
