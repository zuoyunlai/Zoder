import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  MessageSquare,
  ShieldCheck,
  X,
} from "lucide-react";
import { useT } from "../i18n";
import {
  attentionTitleKey,
  isTransientAttentionKind,
  type AttentionItem,
  type AttentionKind,
} from "../state/attention";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";

const KIND_LABEL: Record<AttentionKind, string> = {
  permission: "等待审批",
  elicitation: "等待输入",
  done: "已完成",
  error: "出错",
};

const KIND_TONE: Record<AttentionKind, string> = {
  permission: "text-amber-600 dark:text-amber-400",
  elicitation: "text-sky-600 dark:text-sky-400",
  done: "text-emerald-600 dark:text-emerald-400",
  error: "text-destructive",
};

function KindIcon({ kind }: { kind: AttentionKind }) {
  if (kind === "permission") {
    return <ShieldCheck className={`mt-0.5 h-4 w-4 shrink-0 ${KIND_TONE[kind]}`} />;
  }
  if (kind === "elicitation") {
    return <MessageSquare className={`mt-0.5 h-4 w-4 shrink-0 ${KIND_TONE[kind]}`} />;
  }
  if (kind === "error") {
    return <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${KIND_TONE[kind]}`} />;
  }
  return <CheckCircle2 className={`mt-0.5 h-4 w-4 shrink-0 ${KIND_TONE[kind]}`} />;
}

function relativeTime(
  createdAt: number,
  now: number,
  t: (text: string, params?: Record<string, string | number>) => string,
): string {
  const minutes = Math.floor((now - createdAt) / 60_000);
  if (minutes < 1) return t("刚刚");
  if (minutes < 60) return t("{count} 分钟前", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("{count} 小时前", { count: hours });
  const days = Math.floor(hours / 24);
  return t("{count} 天前", { count: days });
}

export interface AttentionCenterProps {
  items: AttentionItem[];
  sessions?: SessionInfo[];
  activeBackendId?: string;
  onActivate: (id: string) => void;
  onMarkAllRead: () => void;
  onClearRead?: () => void;
  onDismiss: (id: string) => void;
}

export function AttentionCenter({
  items,
  sessions = [],
  activeBackendId,
  onActivate,
  onMarkAllRead,
  onClearRead = () => {},
  onDismiss,
}: AttentionCenterProps) {
  const t = useT();
  const titleFor = (
    sessionId: string,
    fallback?: string,
    backendId?: string,
  ) =>
    (!activeBackendId || !backendId || backendId === activeBackendId
      ? sessions.find((session) => session.sessionId === sessionId)?.title?.trim()
      : undefined) ||
    fallback ||
    sessionId;
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(
    () => new Set(),
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const bellRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const wasOpen = useRef(false);
  const restoreFocus = useRef(false);
  const pendingDismissFocus = useRef(false);
  const unread = items.filter((item) => !item.read).length;
  const bellLabel =
    unread > 0
      ? t("通知（{count} 条未读）", { count: unread })
      : t("通知");
  const hasRead = items.some((item) => item.read);
  const canMarkAllRead = items.some(
    (item) => !item.read && !isTransientAttentionKind(item.kind),
  );
  const ordered = useMemo(
    () => [...items].sort((left, right) => right.createdAt - left.createdAt),
    [items],
  );
  // Escape closes the inbox through the dispatcher; the panel keeps its own local
  // keys. Only one dialog layer handles Escape, so it is gated by `open`.
  useShortcutScope("dialog", {
    onEscape: () => {
      restoreFocus.current = true;
      setOpen(false);
    },
    isEnabled: () => open,
  });
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [open]);

  const visible = unreadOnly
    ? ordered.filter((item) => !item.read)
    : ordered;
  const groups = useMemo(() => {
    const grouped = new Map<string, AttentionItem[]>();
    for (const item of visible) {
      const key = JSON.stringify([item.backendId ?? null, item.sessionId]);
      const existing = grouped.get(key);
      if (existing) existing.push(item);
      else grouped.set(key, [item]);
    }
    return [...grouped.entries()];
  }, [visible]);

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
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      restoreFocus.current = false;
      panelRef.current
        ?.querySelector<HTMLButtonElement>("[data-attention-item]")
        ?.focus();
      return;
    }
    if (wasOpen.current) {
      wasOpen.current = false;
      if (restoreFocus.current) bellRef.current?.focus();
      restoreFocus.current = false;
    }
  }, [open]);

  useEffect(() => {
    if (!open || !pendingDismissFocus.current) return;
    pendingDismissFocus.current = false;
    const first = panelRef.current?.querySelector<HTMLButtonElement>(
      "[data-attention-item]",
    );
    if (first) first.focus();
    else bellRef.current?.focus();
  }, [open, visible]);

  return (
    <div ref={containerRef} className="relative">
      <span className="sr-only" aria-live="polite">
        {unread > 0 ? t("{count} 条未读", { count: unread }) : ""}
      </span>
      <button
        ref={bellRef}
        type="button"
        aria-label={bellLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={t("通知")}
        onClick={() => setOpen((value) => !value)}
        className="relative rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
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
          ref={panelRef}
          role="dialog"
          aria-label={t("通知")}
          onKeyDown={(event) => {
            if (
              !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
            ) {
              return;
            }
            const buttons = [
              ...(panelRef.current?.querySelectorAll<HTMLButtonElement>(
                "[data-attention-item]",
              ) ?? []),
            ];
            if (buttons.length === 0) return;
            event.preventDefault();
            const index = buttons.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            let next = index;
            if (event.key === "ArrowDown") {
              next = index < 0 ? 0 : (index + 1) % buttons.length;
            } else if (event.key === "ArrowUp") {
              next =
                index < 0
                  ? buttons.length - 1
                  : (index - 1 + buttons.length) % buttons.length;
            } else if (event.key === "Home") {
              next = 0;
            } else if (event.key === "End") {
              next = buttons.length - 1;
            }
            buttons[next]?.focus();
          }}
          className="app-popover absolute right-0 top-full z-50 mt-1 w-80 max-w-[85vw] overflow-hidden rounded-xl"
        >
          <div className="flex items-center justify-between border-b border-border px-3 py-2">
            <span className="text-sm font-medium">{t("通知")}</span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                aria-pressed={unreadOnly}
                onClick={() => setUnreadOnly((value) => !value)}
                className={`text-xs ${
                  unreadOnly
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t("只看未读")}
              </button>
              <button
                type="button"
                onClick={onClearRead}
                disabled={!hasRead}
                className="text-xs text-muted-foreground hover:text-foreground disabled:cursor-default disabled:opacity-50"
              >
                {t("清除已读")}
              </button>
              <button
                type="button"
                onClick={onMarkAllRead}
                disabled={!canMarkAllRead}
                className="text-xs text-muted-foreground hover:text-foreground disabled:cursor-default disabled:opacity-50"
              >
                {t("全部已读")}
              </button>
            </div>
          </div>

          {visible.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              {t("暂无通知")}
            </p>
          ) : (
            <div className="max-h-80 overflow-auto">
              {groups.map(([groupKey, groupItems]) => {
                const firstItem = groupItems[0];
                const groupTitle = titleFor(
                  firstItem?.sessionId ?? "",
                  firstItem?.summary,
                  firstItem?.backendId,
                );
                const unreadInGroup = groupItems.filter(
                  (item) => !item.read,
                ).length;
                const collapsed = collapsedGroups.has(groupKey);
                const toggleGroup = () =>
                  setCollapsedGroups((previous) => {
                    const next = new Set(previous);
                    if (next.has(groupKey)) next.delete(groupKey);
                    else next.add(groupKey);
                    return next;
                  });
                return (
                  <section key={groupKey}>
                    <div
                      role="group"
                      aria-label={
                        unreadInGroup > 0
                          ? t("{title}，{count} 条未读", {
                              title: groupTitle,
                              count: unreadInGroup,
                            })
                          : groupTitle
                      }
                      className="sticky top-0 z-10 bg-popover"
                    >
                      <button
                        type="button"
                        aria-expanded={!collapsed}
                        onClick={toggleGroup}
                        className="flex w-full items-center justify-between px-3 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                      >
                        <span className="flex min-w-0 items-center gap-1">
                          {collapsed ? (
                            <ChevronRight className="h-3 w-3 shrink-0" />
                          ) : (
                            <ChevronDown className="h-3 w-3 shrink-0" />
                          )}
                          <span className="truncate">{groupTitle}</span>
                        </span>
                        {unreadInGroup > 0 ? (
                          <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground">
                            {unreadInGroup}
                          </span>
                        ) : null}
                      </button>
                    </div>
                    {collapsed ? null : (
                      <ul>
                    {groupItems.map((item) => (
                      <li
                        key={item.id}
                        className="group flex items-start gap-2 border-b border-border/60 px-2 py-2 last:border-b-0"
                      >
                        <button
                          type="button"
                          data-attention-item
                          onClick={() => {
                            restoreFocus.current = true;
                            onActivate(item.id);
                            setOpen(false);
                          }}
                          className="flex min-w-0 flex-1 items-start gap-2 text-left"
                        >
                          <KindIcon kind={item.kind} />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium">
                                {item.title ||
                                  t(attentionTitleKey(item.kind))}
                              </span>
                              {!item.read ? (
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-500" />
                              ) : null}
                            </span>
                            <span className="block truncate text-xs text-muted-foreground">
                              {t(KIND_LABEL[item.kind])} ·{" "}
                              {relativeTime(item.createdAt, now, t)}
                              {item.backendId ? ` · ${item.backendId}` : ""}
                            </span>
                          </span>
                        </button>
                        {!isTransientAttentionKind(item.kind) ? (
                          <button
                            type="button"
                            aria-label={t("忽略通知")}
                            title={t("忽略通知")}
                            onClick={() => {
                              pendingDismissFocus.current = true;
                              onDismiss(item.id);
                            }}
                            className="mt-0.5 rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus:opacity-100 group-hover:opacity-100"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
