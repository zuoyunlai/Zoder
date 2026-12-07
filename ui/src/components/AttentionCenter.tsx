import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ShieldCheck,
  X,
} from "lucide-react";
import { useT } from "../i18n";
import {
  attentionTitleKey,
  type AttentionItem,
  type AttentionKind,
} from "../state/attention";

const KIND_LABEL: Record<AttentionKind, string> = {
  permission: "等待审批",
  done: "已完成",
  error: "出错",
};

const KIND_TONE: Record<AttentionKind, string> = {
  permission: "text-amber-600 dark:text-amber-400",
  done: "text-emerald-600 dark:text-emerald-400",
  error: "text-destructive",
};

function KindIcon({ kind }: { kind: AttentionKind }) {
  if (kind === "permission") {
    return <ShieldCheck className={`mt-0.5 h-4 w-4 shrink-0 ${KIND_TONE[kind]}`} />;
  }
  if (kind === "error") {
    return <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${KIND_TONE[kind]}`} />;
  }
  return <CheckCircle2 className={`mt-0.5 h-4 w-4 shrink-0 ${KIND_TONE[kind]}`} />;
}

export interface AttentionCenterProps {
  items: AttentionItem[];
  onActivate: (id: string) => void;
  onMarkAllRead: () => void;
  onDismiss: (id: string) => void;
}

export function AttentionCenter({
  items,
  onActivate,
  onMarkAllRead,
  onDismiss,
}: AttentionCenterProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const unread = items.filter((item) => !item.read).length;
  const canMarkAllRead = items.some(
    (item) => !item.read && item.kind !== "permission",
  );
  const ordered = useMemo(
    () => [...items].sort((left, right) => right.createdAt - left.createdAt),
    [items],
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-label={t("通知")}
        title={t("通知")}
        onClick={() => setOpen((value) => !value)}
        className="relative rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <Bell className="h-4 w-4" />
        {unread > 0 ? (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] leading-none text-destructive-foreground">
            {unread > 9 ? "9+" : unread}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={t("通知")}
          className="absolute right-0 top-full z-50 mt-1 w-80 max-w-[85vw] overflow-hidden rounded-xl border border-border bg-card shadow-xl"
        >
          <div className="flex items-center justify-between border-b border-border px-3 py-2">
            <span className="text-sm font-medium">{t("通知")}</span>
            <button
              type="button"
              onClick={onMarkAllRead}
              disabled={!canMarkAllRead}
              className="text-xs text-muted-foreground hover:text-foreground disabled:cursor-default disabled:opacity-50"
            >
              {t("全部已读")}
            </button>
          </div>

          {ordered.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              {t("暂无通知")}
            </p>
          ) : (
            <ul className="max-h-80 overflow-auto">
              {ordered.map((item) => (
                <li
                  key={item.id}
                  className="group flex items-start gap-2 border-b border-border/60 px-2 py-2 last:border-b-0"
                >
                  <button
                    type="button"
                    onClick={() => {
                      onActivate(item.id);
                      setOpen(false);
                    }}
                    className="flex min-w-0 flex-1 items-start gap-2 text-left"
                  >
                    <KindIcon kind={item.kind} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">
                          {item.title || t(attentionTitleKey(item.kind))}
                        </span>
                        {!item.read ? (
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-500" />
                        ) : null}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {item.summary ? `${item.summary} · ` : ""}
                        {t(KIND_LABEL[item.kind])}
                      </span>
                    </span>
                  </button>
                  {item.kind !== "permission" ? (
                    <button
                      type="button"
                      aria-label={t("忽略通知")}
                      title={t("忽略通知")}
                      onClick={() => onDismiss(item.id)}
                      className="mt-0.5 rounded p-1 text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground focus:opacity-100 group-hover:opacity-100"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
