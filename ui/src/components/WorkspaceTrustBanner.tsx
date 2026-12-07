import { AlertTriangle } from "lucide-react";
import { useT } from "../i18n";

export interface WorkspaceTrustBannerProps {
  workspace: string;
  trust: "trusted" | "untrusted" | "unknown";
  onTrust: () => void | Promise<void>;
  onExplain: () => void;
}

export function WorkspaceTrustBanner({
  workspace,
  trust,
  onTrust,
  onExplain,
}: WorkspaceTrustBannerProps) {
  const t = useT();

  if (trust === "trusted") return null;

  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-800 dark:text-amber-200"
    >
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1" title={workspace}>
        {t("此工作区未被信任：AGENTS.md、项目技能、hooks、插件与 MCP 不会加载。")}
      </span>
      <button
        type="button"
        onClick={() => void onTrust()}
        className="shrink-0 rounded-md border border-amber-500/50 px-2 py-1 text-xs"
      >
        {t("信任此工作区")}
      </button>
      <button
        type="button"
        onClick={onExplain}
        className="shrink-0 rounded-md border border-amber-500/50 px-2 py-1 text-xs"
      >
        {t("查看说明")}
      </button>
    </div>
  );
}
