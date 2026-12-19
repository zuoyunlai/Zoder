import { useEffect, useRef, useState } from "react";
import type { PermissionOption } from "@agentclientprotocol/sdk";
import { Check, Copy } from "lucide-react";
import { useT } from "../i18n";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";

export interface PermissionDialogProps {
  permission: {
    title: string;
    options: PermissionOption[];
    kind?: string;
    details?: string;
    description?: string;
    sessionId?: string;
    childThreadName?: string;
  };
  onAllow: (optionId: string) => void;
  onReject: () => void;
}

const OPTION_LABELS: Record<string, string> = {
  allow_once: "允许一次",
  allow_always: "始终允许",
  reject_once: "本次拒绝",
  reject_always: "始终拒绝",
};

const KIND_LABELS: Record<string, string> = {
  read: "读取",
  edit: "编辑",
  delete: "删除",
  move: "移动",
  search: "搜索",
  execute: "执行",
  think: "思考",
  fetch: "网络请求",
  switch_mode: "切换模式",
  other: "其他",
};

function optionLabel(option: PermissionOption): string {
  return (
    OPTION_LABELS[option.kind] ??
    OPTION_LABELS[option.optionId] ??
    option.name
  );
}

function isReject(option: PermissionOption): boolean {
  return option.kind === "reject_once" || option.kind === "reject_always";
}

export function PermissionDialog({
  permission,
  onAllow,
  onReject,
}: PermissionDialogProps) {
  const t = useT();
  const firstAllow = useRef<HTMLButtonElement | null>(null);
  const [detailsCopied, setDetailsCopied] = useState(false);
  const openerRef = useRef<HTMLElement | null>(null);
  useShortcutScope("dialog", { onEscape: onReject });
  const firstAllowIndex = permission.options.findIndex(
    (option) => !isReject(option),
  );

  async function copyDetails() {
    if (!permission.details) return;
    try {
      await navigator.clipboard.writeText(permission.details);
      setDetailsCopied(true);
      window.setTimeout(() => setDetailsCopied(false), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  useEffect(() => {
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      opener?.focus?.();
    };
  }, []);

  useEffect(() => {
    firstAllow.current?.focus();
  }, [permission]);

  return (
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="permission-dialog-title"
        tabIndex={-1}
        className="app-dialog w-full max-w-md rounded-2xl p-6"
      >
        <div className="flex items-center gap-2">
          <h2 id="permission-dialog-title" className="text-lg font-semibold">
            {t("需要审批")}
          </h2>
          {permission.kind ? (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              {t(KIND_LABELS[permission.kind] ?? permission.kind)}
            </span>
          ) : null}
        </div>
        {permission.childThreadName ? (
          <p className="mt-2 rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">
            {t("子线程 {name} 正在请求权限").replace("{name}", permission.childThreadName)}
          </p>
        ) : null}
        <p className="mt-2 break-words text-sm text-muted-foreground">
          {permission.title || t("工具调用")}
        </p>
        {permission.description ? (
          <p className="mt-2 rounded-md bg-muted px-3 py-2 text-sm text-foreground">
            {permission.description}
          </p>
        ) : null}
        {permission.details ? (
          <div className="mt-3 overflow-hidden rounded-md border border-border">
            <div className="flex items-center justify-between border-b border-border bg-muted/40 px-2 py-1 text-[11px] text-muted-foreground">
              <span>{t("详情")}</span>
              <button
                type="button"
                aria-label={detailsCopied ? t("已复制") : t("复制详情")}
                onClick={() => void copyDetails()}
                className="flex items-center gap-1 rounded px-1 py-0.5 hover:text-foreground"
              >
                {detailsCopied ? (
                  <Check className="h-3 w-3" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                {detailsCopied ? t("已复制") : t("复制详情")}
              </button>
            </div>
            <pre className="max-h-40 overflow-auto bg-background p-2 font-mono text-xs whitespace-pre-wrap">
              {permission.details}
            </pre>
          </div>
        ) : null}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {permission.options.map((option, index) => (
            <button
              key={option.optionId}
              ref={index === firstAllowIndex ? firstAllow : undefined}
              type="button"
              onClick={() => onAllow(option.optionId)}
              className={
                isReject(option)
                  ? "rounded-md border border-border px-3 py-1.5 text-sm"
                  : "rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
              }
            >
              {t(optionLabel(option))}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
