import { Check, Copy } from "lucide-react";
import { useT } from "../../i18n";
import { localizeBackendMessage } from "../../backendMessages";
import { redactErrorDetails } from "../../redaction";

export interface ConnectionTestView {
  ok: boolean;
  problems: string[];
  reason?: string | null;
  elapsedMs?: number | null;
  live?: {
    agentName?: string | null;
    agentVersion?: string | null;
    protocolVersion?: number | null;
  } | null;
}

interface ConnectionTestResultProps {
  view: ConnectionTestView;
  copied: boolean;
  onCopy: () => void;
  showLive?: boolean;
}

export function ConnectionTestResult({
  view,
  copied,
  onCopy,
  showLive = false,
}: ConnectionTestResultProps) {
  const t = useT();
  return (
    <div className="space-y-1 text-xs">
      <p
        className={
          view.ok
            ? "text-emerald-600 dark:text-emerald-400"
            : "text-destructive"
        }
      >
        {view.ok ? t("连接正常") : t("连接失败")}
        {view.elapsedMs !== null && view.elapsedMs !== undefined
          ? ` · ${t("耗时 {ms} 毫秒", { ms: view.elapsedMs })}`
          : ""}
      </p>
      {showLive && view.live?.agentName ? (
        <p className="text-muted-foreground">
          {t("智能体：{value}", {
            value: [view.live.agentName, view.live.agentVersion]
              .filter((part) => part !== null && part !== undefined && part !== "")
              .join(" "),
          })}
        </p>
      ) : null}
      {showLive &&
      view.live?.protocolVersion !== null &&
      view.live?.protocolVersion !== undefined ? (
        <p className="text-muted-foreground">
          {t("协议版本 {version}", {
            version: view.live.protocolVersion,
          })}
        </p>
      ) : null}
      {view.reason ? (
        <p className="text-muted-foreground">
          {t("原因：{reason}", {
            reason: localizeBackendMessage(
              redactErrorDetails(view.reason) || t("详细信息已隐去"),
              t,
            ),
          })}
        </p>
      ) : null}
      {view.problems.length > 0 ? (
        <details className="rounded-md border border-border p-2">
          <summary className="cursor-pointer text-muted-foreground">
            {t("错误详情")}
          </summary>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-destructive">
            {view.problems.map((problem, index) => (
              <li key={`${index}-${problem}`}>
                {localizeBackendMessage(
                  redactErrorDetails(problem) || t("详细信息已隐去"),
                  t,
                )}
              </li>
            ))}
          </ul>
          <button
            type="button"
            aria-label={t("复制错误详情")}
            onClick={onCopy}
            className="mt-1 flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground"
          >
            {copied ? (
              <Check className="h-3 w-3" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            {copied ? t("已复制") : t("复制")}
          </button>
        </details>
      ) : null}
    </div>
  );
}
