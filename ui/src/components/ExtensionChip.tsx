import { useEffect, useRef, useState } from "react";
import { Puzzle } from "lucide-react";
import { extensionName, type ExtensionEntry } from "../extensions";
import { useT } from "../i18n";

export interface ExtensionChipProps {
  extensions: ExtensionEntry[];
  onManage: () => void;
}

export function ExtensionChip({ extensions, onManage }: ExtensionChipProps) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-label={t("已启用扩展")}
        title={t("已启用扩展")}
        onClick={() => setOpen((current) => !current)}
        className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <Puzzle className="h-3.5 w-3.5" />
        {extensions.length}
      </button>
      {open ? (
        <div className="absolute bottom-full left-0 z-30 mb-2 w-64 overflow-hidden rounded-xl border border-border bg-card shadow-xl">
          <p className="px-3 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
            {t("已启用扩展")}
          </p>
          <div className="max-h-64 overflow-y-auto py-1">
            {extensions.length === 0 ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                {t("还没有启用的扩展。")}
              </p>
            ) : (
              extensions.map((entry) => (
                <button
                  key={entry.configKey ?? extensionName(entry.extension)}
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onManage();
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted"
                >
                  <Puzzle className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-sm">
                    {extensionName(entry.extension)}
                  </span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    {entry.extension.type}
                  </span>
                </button>
              ))
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onManage();
            }}
            className="w-full border-t border-border px-3 py-2 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {t("管理扩展")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
