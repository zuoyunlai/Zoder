import { useEffect, useRef } from "react";
import type { PermissionOption } from "@agentclientprotocol/sdk";
import { useT } from "../i18n";

export interface PermissionDialogProps {
  permission: {
    title: string;
    options: PermissionOption[];
    kind?: string;
    details?: string;
    description?: string;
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
  const firstAllowIndex = permission.options.findIndex(
    (option) => !isReject(option),
  );

  useEffect(() => {
    firstAllow.current?.focus();
  }, [permission]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="permission-dialog-title"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") onReject();
        }}
        className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xl"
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
        <p className="mt-2 break-words text-sm text-muted-foreground">
          {permission.title}
        </p>
        {permission.description ? (
          <p className="mt-2 rounded-md bg-muted px-3 py-2 text-sm text-foreground">
            {permission.description}
          </p>
        ) : null}
        {permission.details ? (
          <pre className="mt-3 max-h-40 overflow-auto rounded-md border border-border bg-background p-2 font-mono text-xs whitespace-pre-wrap">
            {permission.details}
          </pre>
        ) : null}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {permission.options.map((option, index) => (
            <button
              key={option.optionId}
              ref={index === firstAllowIndex ? firstAllow : undefined}
              type="button"
              onClick={() =>
                isReject(option) ? onReject() : onAllow(option.optionId)
              }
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
