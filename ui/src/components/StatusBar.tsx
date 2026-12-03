import type { ConnectionStatus, Usage } from "../state/store";

export interface StatusBarProps {
  status: ConnectionStatus;
  model?: string;
  usage: Usage | null;
}

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connecting: "连接中",
  ready: "就绪",
  streaming: "生成中",
  error: "连接异常",
};

export function StatusBar({ status, model, usage }: StatusBarProps) {
  return (
    <footer className="flex items-center justify-between border-t border-border px-4 py-1.5 text-xs text-muted-foreground">
      <span>{STATUS_LABEL[status]}</span>
      <span className="flex items-center gap-4">
        {model ? <span>{model}</span> : null}
        {usage ? (
          <span>
            {usage.used.toLocaleString("zh-CN")} /{" "}
            {usage.size.toLocaleString("zh-CN")}
          </span>
        ) : null}
      </span>
    </footer>
  );
}
