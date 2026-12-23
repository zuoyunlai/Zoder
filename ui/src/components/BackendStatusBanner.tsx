import { AlertTriangle } from "lucide-react";
import { useT } from "../i18n";
import { redactErrorDetails } from "../redaction";
import type { BackendStatus } from "../state/store";

export interface BackendStatusBannerProps {
  status: BackendStatus | null;
  onRetry: () => void;
  onSwitchToBundled: () => void;
}

/**
 * External backend failures from the desktop runtime (FR-015). Bundled
 * failures keep the existing startup/reconnect UX in `ConnectionBanner`.
 */
export function BackendStatusBanner({
  status,
  onRetry,
  onSwitchToBundled,
}: BackendStatusBannerProps) {
  const t = useT();

  if (!status || status.kind === "bundled" || status.state !== "error") {
    return null;
  }

  return (
    <div
      role="alert"
      className="flex items-center gap-3 border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive"
    >
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span className="flex-1">
        <span>{t("外部后端不可用")}</span>
        {status.reason ? (
          <span className="ml-2 opacity-80">
            {redactErrorDetails(status.reason) || t("详细信息已隐去")}
          </span>
        ) : null}
      </span>
      <button
        type="button"
        onClick={onRetry}
        className="shrink-0 rounded-md border border-destructive/40 px-2 py-1"
      >
        {t("重试后端")}
      </button>
      <button
        type="button"
        onClick={onSwitchToBundled}
        className="shrink-0 rounded-md border border-destructive/40 px-2 py-1"
      >
        {t("切换到内置 goose")}
      </button>
    </div>
  );
}
