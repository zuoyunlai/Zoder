import { X } from "lucide-react";
import { useT } from "../i18n";
import type { CommandHandoff } from "./CommandPalette";

interface HandoffBarProps {
  sourceTitle: string;
  items: CommandHandoff[];
  onRun: (item: CommandHandoff) => void;
  onDismiss: () => void;
}

export function HandoffBar({
  sourceTitle,
  items,
  onRun,
  onDismiss,
}: HandoffBarProps) {
  const t = useT();
  if (items.length === 0) return null;

  return (
    <div
      role="status"
      className="mx-4 mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-card px-3 py-2 text-xs shadow-[var(--shadow-raised)]"
    >
      <span className="text-muted-foreground">
        {t("已完成：{title}", { title: sourceTitle })}
      </span>
      <span className="text-muted-foreground">{t("接下来")}</span>
      {items.map((item, index) => (
        <button
          key={`${item.commandId ?? item.prompt ?? item.label}-${index}`}
          type="button"
          onClick={() => onRun(item)}
          className="rounded border border-border bg-background px-2 py-1 text-xs text-foreground hover:bg-accent"
        >
          {t(item.label)}
        </button>
      ))}
      <button
        type="button"
        aria-label={t("关闭")}
        onClick={onDismiss}
        className="ml-auto rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
