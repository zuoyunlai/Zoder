import { useState } from "react";
import { AlertTriangle, Check, Copy } from "lucide-react";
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
  const [copied, setCopied] = useState(false);

  async function copyError() {
    if (!error) return;
    try {
      await navigator.clipboard.writeText(error);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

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
        <button
          type="button"
          aria-label={copied ? t("已复制") : t("复制")}
          title={copied ? t("已复制") : t("复制")}
          onClick={() => void copyError()}
          className="shrink-0 rounded-md border border-destructive/40 p-1"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </button>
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
