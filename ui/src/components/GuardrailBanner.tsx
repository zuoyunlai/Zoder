import { AlertTriangle, X } from "lucide-react";
import { useT } from "../i18n";
import { formatCost } from "../usage";
import type { GuardrailWarning } from "../guardrails";

interface GuardrailBannerProps {
  warnings: GuardrailWarning[];
  contextPercent: number | null;
  sessionCostUsd: number | null;
  turnCostUsd: number | null;
  sessionBudgetUsd: number | null;
  turnBudgetUsd: number | null;
  estimated?: boolean;
  onCompact: () => void;
  onNewSession: () => void;
  onDismiss: () => void;
}

export function GuardrailBanner({
  warnings,
  contextPercent,
  sessionCostUsd,
  turnCostUsd,
  sessionBudgetUsd,
  turnBudgetUsd,
  estimated = false,
  onCompact,
  onNewSession,
  onDismiss,
}: GuardrailBannerProps) {
  const t = useT();
  if (warnings.length === 0) return null;

  const critical = warnings.some((warning) => warning.severity === "critical");
  const showCompact = warnings.some(
    (warning) => warning.kind === "context-critical",
  );
  const messages = warnings.map((warning) => {
    if (warning.kind === "context-critical") {
      return t("上下文已用 {percent}%，建议压缩或新开会话", {
        percent: contextPercent ?? 0,
      });
    }
    if (warning.kind === "session-budget") {
      return `${t("本会话成本 {cost}，已达预算 {budget}", {
        cost: formatCost(sessionCostUsd ?? 0),
        budget: formatCost(sessionBudgetUsd ?? 0),
      })}${estimated ? t("（估算）") : ""}`;
    }
    return `${t("本轮成本 {cost}，已达单轮预算 {budget}", {
      cost: formatCost(turnCostUsd ?? 0),
      budget: formatCost(turnBudgetUsd ?? 0),
    })}${estimated ? t("（估算）") : ""}`;
  });

  return (
    <div
      role="alert"
      className={`mx-4 mt-3 flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-xs ${
        critical
          ? "border-destructive/40 bg-destructive/10 text-destructive"
          : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
      }`}
    >
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1">{messages.join("；")}</span>
      {showCompact ? (
        <button
          type="button"
          onClick={onCompact}
          className="shrink-0 rounded border border-border bg-background px-2 py-1 text-xs text-foreground hover:bg-accent"
        >
          {t("压缩上下文")}
        </button>
      ) : null}
      <button
        type="button"
        onClick={onNewSession}
        className="shrink-0 rounded border border-border bg-background px-2 py-1 text-xs text-foreground hover:bg-accent"
      >
        {t("新建会话")}
      </button>
      <button
        type="button"
        aria-label={t("关闭")}
        onClick={onDismiss}
        className="shrink-0 rounded p-1 text-current hover:bg-accent"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
