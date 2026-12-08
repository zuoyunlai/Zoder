import { ShieldAlert } from "lucide-react";
import { useT } from "../i18n";

export function WorkspaceTrustDialog({
  workspace,
  onDecide,
}: {
  workspace: string;
  onDecide: (trusted: boolean) => void;
}) {
  const t = useT();
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="workspace-trust-title"
        className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-2xl"
      >
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-5 w-5 text-amber-500" aria-hidden />
          <h2 id="workspace-trust-title" className="text-base font-semibold">
            {t("是否信任此工作区？")}
          </h2>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          {t(
            "信任后，项目内的 AGENTS.md / CLAUDE.md、技能、hooks 与插件 MCP 服务器会进入会话；不加载则只使用用户级内容。命令仍以你的权限运行。",
          )}
        </p>
        <code className="mt-3 block truncate rounded bg-muted px-2 py-1 text-xs">
          {workspace}
        </code>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => onDecide(false)}
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted"
          >
            {t("不加载")}
          </button>
          <button
            type="button"
            onClick={() => onDecide(true)}
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground hover:opacity-90"
          >
            {t("信任并加载")}
          </button>
        </div>
        <p className="mt-3 text-[11px] text-muted-foreground">
          {t("可在 设置 → 工作区信任 中撤销。")}
        </p>
      </div>
    </div>
  );
}
