import { useState } from "react";
import { AlertTriangle, Check, Copy } from "lucide-react";
import { useT } from "../i18n";
import type { RemoteErrorType } from "../remoteStatus";
import type { ConnectionStatus } from "../state/store";

/**
 * Aliased rather than restated: this and `RemoteErrorType` must describe the same
 * set of `remote_ssh::SshError::type_tag()` returns, and a second union drifts
 * silently the moment the Rust side adds a tag.
 */
export type SshErrorType = RemoteErrorType;

export interface ConnectionBannerProps {
  status: ConnectionStatus;
  error: string | null;
  onReconnect: () => void;
  /** Classified SSH error type (T011). Only meaningful when status is "error". */
  errorType?: SshErrorType | null;
  /** Sanitized SSH stderr details (T011). */
  errorDetails?: string | null;
}

export function ConnectionBanner({
  status,
  error,
  onReconnect,
  errorType,
  errorDetails,
}: ConnectionBannerProps) {
  const t = useT();
  const [copied, setCopied] = useState(false);

  async function copyError() {
    const text = errorDetails || error;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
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

  if (error || errorType) {
    const displayMessage = resolveSshErrorMessage(
      t,
      errorType,
      errorDetails,
      error,
    );

    return (
      <div
        role="alert"
        className="flex items-center gap-3 border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive"
      >
        <AlertTriangle className="h-4 w-4 shrink-0" />
        <span className="flex-1">{displayMessage}</span>
        {(errorDetails || error) && (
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
        )}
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

/**
 * The one place the four SSH error tags become copy. The settings panel renders
 * the same line next to the profile that failed, so an import beats a second
 * table that can drift (FR-008, AC-008).
 */
export function resolveSshErrorMessage(
  t: (key: string) => string,
  errorType: SshErrorType | null | undefined,
  errorDetails: string | null | undefined,
  fallback: string | null,
): string {
  switch (errorType) {
    case "auth_failed":
      return t("SSH 认证失败，请检查密钥文件。");
    case "timeout":
      return t("连接超时，请检查网络和目标主机是否可达。");
    case "unreachable":
      return t("主机不可达，请检查网络连接。");
    case "unknown":
      return errorDetails || t("发生了未知错误。");
    default:
      return fallback || t("发生了未知错误。");
  }
}
