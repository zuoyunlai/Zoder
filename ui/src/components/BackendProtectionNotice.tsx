import { ShieldAlert, ShieldCheck } from "lucide-react";
import { useT } from "../i18n";

const BRIDGE_LINE =
  "Zoder 桥：MCP 凭据在桥内解析且不写入日志、方法级审计、按后端隔离的审批路由与 Zoder MCP 授权。";

/**
 * Protection scope matrix for the active backend (FR-007). Every backend kind
 * shows what it protects on its own and what the Zoder bridge guarantees —
 * bundled via Zoder's goose patches, external without those patches, and
 * terminal-hosted with structured capabilities degraded.
 */
function protectionLines(kind: string): string[] {
  if (kind === "bundled") {
    return [
      "后端内保护：工作区信任、命令策略、工具输出脱敏与密钥代理（来自 Zoder 的 goose 补丁）。",
      BRIDGE_LINE,
    ];
  }
  if (kind === "terminal") {
    return [
      "终端托管降级：不提供结构化审批卡、能力探测与工具卡，能力层级低于结构化 ACP 后端。",
      "权限与交互提示需在终端视图直接回答，不经过结构化审批。",
    ];
  }
  return [
    "外部后端以当前用户权限运行，不继承 Zoder 的 goose 补丁：工作区信任、命令策略和工具输出脱敏需由你自行把关。",
    BRIDGE_LINE,
  ];
}

export function BackendProtectionNotice({ kind }: { kind?: string }) {
  const t = useT();
  if (!kind) return null;
  const bundled = kind === "bundled";
  const Icon = bundled ? ShieldCheck : ShieldAlert;
  return (
    <section
      role="note"
      aria-label={t("后端保障范围")}
      className="mx-3 mb-2 flex items-start gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
    >
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="space-y-0.5">
        {protectionLines(kind).map((line) => (
          <p key={line}>{t(line)}</p>
        ))}
      </div>
    </section>
  );
}
