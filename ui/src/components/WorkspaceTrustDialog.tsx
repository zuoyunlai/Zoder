import { useEffect, useRef } from "react";
import { useT } from "../i18n";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";

export interface WorkspaceTrustDialogProps {
  open: boolean;
  path: string;
  error?: string | null;
  onDecide: (decision: "trusted" | "untrusted") => void | Promise<void>;
  onCancel: () => void;
}

export function WorkspaceTrustDialog({
  open,
  path,
  error,
  onDecide,
  onCancel,
}: WorkspaceTrustDialogProps) {
  const t = useT();
  const trustRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useShortcutScope("dialog", {
    onEscape: onCancel,
    isEnabled: () => open,
  });

  useEffect(() => {
    if (!open) return;
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    trustRef.current?.focus();
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      opener?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="workspace-trust-title"
        className="app-dialog w-full max-w-md rounded-2xl p-6"
      >
        <h2 id="workspace-trust-title" className="text-lg font-semibold">
          {t("是否信任此工作区？")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("信任后才会加载此工作区中项目可控的指令、技能、hooks、插件与 MCP。")}
        </p>
        <p className="mt-3 break-all rounded-md border border-border bg-muted/40 px-2 py-1 text-xs text-muted-foreground">
          {path}
        </p>

        <div className="mt-4 space-y-3 text-sm">
          <div>
            <p className="font-medium">{t("会加载：")}</p>
            <p className="mt-1 text-muted-foreground">
              {t(
                "AGENTS.md / CLAUDE.md / .goosehints、项目技能、.claude/settings.json 的 hooks、.agents/plugins 的 hooks/MCP/skills。",
              )}
            </p>
          </div>
          <div>
            <p className="font-medium">{t("不会做：")}</p>
            <p className="mt-1 text-muted-foreground">
              {t("不是沙箱；命令仍以你的权限运行；工具权限与审批仍然生效。")}
            </p>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("信任只影响新会话；已经打开的会话保留创建时的快照。")}
          </p>
        </div>

        {error ? (
          <p role="alert" className="mt-3 text-xs text-red-600 dark:text-red-400">
            {t("保存信任设置失败：{message}", { message: error })}
          </p>
        ) : null}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          >
            {t("取消")}
          </button>
          <button
            type="button"
            onClick={() => void onDecide("untrusted")}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          >
            {t("不加载并打开")}
          </button>
          <button
            ref={trustRef}
            type="button"
            onClick={() => void onDecide("trusted")}
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
          >
            {t("信任并打开")}
          </button>
        </div>
      </section>
    </div>
  );
}
