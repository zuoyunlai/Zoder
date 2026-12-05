import { useT } from "../i18n";
import type { ConnectionStatus, Usage } from "../state/store";

export interface StatusBarProps {
  status: ConnectionStatus;
  provider?: string;
  model?: string;
  usage: Usage | null;
}

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connecting: "连接中",
  ready: "就绪",
  streaming: "生成中",
  error: "连接异常",
};

const STATUS_DOT: Record<ConnectionStatus, string> = {
  connecting: "bg-amber-500 animate-pulse",
  ready: "bg-emerald-500",
  streaming: "bg-sky-500 animate-pulse",
  error: "bg-destructive",
};

export function StatusBar({ status, provider, model, usage }: StatusBarProps) {
  const t = useT();
  const percent =
    usage && usage.size > 0
      ? Math.min(100, Math.round((usage.used / usage.size) * 100))
      : null;
  const usageClass =
    percent === null
      ? ""
      : percent >= 95
        ? "text-destructive"
        : percent >= 80
          ? "text-amber-600 dark:text-amber-400"
          : "";
  return (
    <footer className="flex items-center justify-between border-t border-border px-4 py-1.5 text-xs text-muted-foreground">
      <span className="flex items-center gap-2">
        <span className={`h-2 w-2 rounded-full ${STATUS_DOT[status]}`} />
        {t(STATUS_LABEL[status])}
      </span>
      <span className="flex items-center gap-4">
        {provider ? <span>{provider}</span> : null}
        {model ? <span>{model}</span> : null}
        {usage ? (
          <span
            className={usageClass}
            title={t("上下文用量")}
            aria-label={t("上下文用量")}
          >
            {usage.used.toLocaleString("zh-CN")} /{" "}
            {usage.size.toLocaleString("zh-CN")}
            {percent !== null ? ` (${percent}%)` : ""}
          </span>
        ) : null}
      </span>
    </footer>
  );
}
