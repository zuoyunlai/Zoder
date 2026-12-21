import { ShieldAlert } from "lucide-react";
import { useT } from "../i18n";

/**
 * FR-007: external backends do not inherit Zoder's goose patches. Keep the
 * protection differences visible on the thread page, while stating exactly
 * which boundaries the Rust bridge still enforces.
 */
export function BackendProtectionNotice({ kind }: { kind?: string }) {
  const t = useT();
  if (!kind || kind === "bundled" || kind === "terminal") return null;
  return (
    <section
      role="note"
      aria-label={t("外部后端保护范围")}
      className="mx-3 mb-2 flex items-start gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
    >
      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="space-y-0.5">
        <p>
          {t(
            "外部后端以当前用户权限运行，不继承 Zoder 的 goose 补丁：工作区信任、命令策略和工具输出脱敏需由你自行把关。",
          )}
        </p>
        <p>
          {t(
            "Zoder 桥仍提供：MCP 凭据在桥内解析且不写入日志、方法级审计、按后端隔离的审批路由与 Zoder MCP 授权。",
          )}
        </p>
      </div>
    </section>
  );
}
