import { AlertTriangle } from "lucide-react";
import { useT } from "../i18n";
import type { ConnectionStatus } from "../state/store";

export interface ConnectionBannerProps {
  status: ConnectionStatus;
  error: string | null;
  onReconnect: () => void;
}

export function ConnectionBanner({
  status,
  error,
  onReconnect,
}: ConnectionBannerProps) {
  const t = useT();
  if (status === "connecting") {
    return (
      <div className="border-b border-border bg-muted px-4 py-2 text-sm text-muted-foreground">
        {t("正在连接…")}
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="flex items-center gap-3 border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive"
      >
        <AlertTriangle className="h-4 w-4 shrink-0" />
        <span className="flex-1">{error}</span>
        {status === "error" ? (
          <button
            type="button"
            onClick={onReconnect}
            className="rounded-md border border-destructive/40 px-2 py-1"
          >
            {t("重连")}
          </button>
        ) : null}
      </div>
    );
  }

  return null;
}
