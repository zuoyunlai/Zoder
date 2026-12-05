import { useEffect, useRef, useState } from "react";
import { Puzzle, Search } from "lucide-react";
import { extensionName, type ExtensionEntry } from "../extensions";
import { useT } from "../i18n";

export interface ExtensionChipProps {
  entries: ExtensionEntry[];
  onToggle: (entry: ExtensionEntry, enabled: boolean) => void | Promise<void>;
  onManage: () => void;
}

function entryKey(entry: ExtensionEntry): string {
  return entry.configKey ?? `${entry.extension.type}:${extensionName(entry.extension)}`;
}

export function ExtensionChip({
  entries,
  onToggle,
  onManage,
}: ExtensionChipProps) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  async function toggle(entry: ExtensionEntry) {
    const key = entryKey(entry);
    if (pending[key]) return;
    setPending((previous) => ({ ...previous, [key]: true }));
    try {
      await onToggle(entry, !entry.enabled);
    } finally {
      setPending((previous) => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
    }
  }

  const enabledCount = entries.filter((entry) => entry.enabled).length;
  const filtered = entries.filter((entry) =>
    extensionName(entry.extension)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );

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
        {enabledCount}
      </button>
      {open ? (
        <div className="absolute bottom-full left-0 z-30 mb-2 w-72 overflow-hidden rounded-xl border border-border bg-card shadow-xl">
          <div className="border-b border-border p-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("搜索扩展…")}
                aria-label={t("搜索扩展…")}
                className="w-full rounded-md border border-input bg-background py-1 pl-7 pr-2 text-xs outline-none"
              />
            </div>
          </div>
          <p className="px-3 pb-1 pt-2 text-[11px] text-muted-foreground">
            {t("当前聊天会话使用的扩展")}
          </p>
          <div className="max-h-48 overflow-y-auto py-1">
            {filtered.length === 0 ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                {t("未找到扩展")}
              </p>
            ) : (
              filtered.map((entry) => {
                const key = entryKey(entry);
                return (
                  <div
                    key={key}
                    className="flex items-center gap-2 px-3 py-1.5"
                  >
                    <Puzzle className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate text-sm">
                      {extensionName(entry.extension)}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={entry.enabled}
                      aria-label={extensionName(entry.extension)}
                      disabled={pending[key]}
                      onClick={() => void toggle(entry)}
                      className={`relative h-4 w-7 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
                        entry.enabled ? "bg-primary" : "bg-muted"
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-3 w-3 rounded-full bg-background transition-all ${
                          entry.enabled ? "left-3.5" : "left-0.5"
                        }`}
                      />
                    </button>
                  </div>
                );
              })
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
