import { useState } from "react";
import { AlertTriangle, Check, Copy } from "lucide-react";
import { useT } from "../i18n";
import { redactErrorDetails } from "../redaction";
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
  /** SSH stderr details; this component redacts them at render time (T011). */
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
    // The copy button hands the same raw text to the clipboard, which leaves the
    // app's own process; it is filtered on the way out just like the render path.
    // When every line had to be dropped the banner falls back to a generic
    // sentence, so the clipboard must carry that very sentence: returning
    // silently left the user with neither a copied text nor a "已复制" hint.
    const text =
      redactErrorDetails(errorDetails || error || "") || t("发生了未知错误。");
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
 * The one place the SSH error tags become copy. The settings panel renders
 * the same line next to the profile that failed, so an import beats a second
 * table that can drift (FR-008, AC-008).
 *
 * Every tag is a cause the user can act on, so the sentence has to name the
 * machine at fault — "this machine has no OpenSSH" and "the remote host has no
 * command" are the same shape of failure and send the user to opposite places.
 * A tag may also arrive after the connection was already up (the backend's lazy
 * liveness reconcile), so no line may claim the dial itself never worked.
 */
export function resolveSshErrorMessage(
  t: (key: string) => string,
  errorType: SshErrorType | null | undefined,
  errorDetails: string | null | undefined,
  fallback: string | null,
): string {
  switch (errorType) {
    case "auth_failed":
      // One tag, two causes: T019a folds an over-open private-key ACL into
      // `auth_failed`, so this line has to point at both or the ACL user is told
      // to regenerate a key that will be rejected for the same reason.
      return t(
        "SSH 认证失败：请检查私钥是否由 ssh-agent 提供、公钥是否已授权；若私钥文件权限过于宽松，请收紧为仅当前用户可读。",
      );
    case "timeout":
      return t("连接超时，请检查网络和目标主机是否可达。");
    case "unreachable":
      return t("主机不可达，请检查网络连接。");
    case "missing_ssh":
      return t(
        "本机没有 OpenSSH（ssh.exe）。请在 Windows「设置 → 应用 → 可选功能」中安装「OpenSSH 客户端」，或用 where.exe ssh 自查后重试。",
      );
    case "host_key_unknown":
      // No hint that the key was recorded or trusted for the user: the client
      // performs no host-key comparison and never writes known_hosts (T012).
      return t(
        "该主机的密钥未被信任，或与已有记录不一致。Zoder 不会替你接受主机密钥：请在系统终端用 ssh 连接一次，核对指纹后再试。",
      );
    case "remote_command_missing":
      return t(
        "远程主机上找不到要启动的命令（例如 goose）。请在该主机上确认它已安装并在 PATH 中；这与本机是否装有 OpenSSH 无关。",
      );
    case "unknown": {
      // The most likely shape on the default Windows path is exit 255 with an
      // empty stderr, so the fallback has to stand alone rather than prefix a
      // blank detail. The detail is the child's raw text: the Rust-side
      // `sanitize_stderr` is keyword based and can let a key path through, so it
      // is filtered again here (NFR-005) and an all-secret payload reads as the
      // generic sentence instead of emptying the banner.
      const details = redactErrorDetails(errorDetails?.trim() || "");
      return details || t("发生了未知错误。");
    }
    default:
      return redactErrorDetails(fallback || "") || t("发生了未知错误。");
  }
}
