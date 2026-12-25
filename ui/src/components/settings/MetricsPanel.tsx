import { useSyncExternalStore } from "react";
import { BarChart3 } from "lucide-react";
import { useT } from "../../i18n";
import {
  clearLocalMetrics,
  getLocalMetrics,
  subscribeLocalMetrics,
} from "../../metrics";
import { formatCost } from "../../usage";

function formatDuration(ms: number | null, t: (text: string) => string): string {
  if (ms === null) return "—";
  if (ms < 60_000) return t("{seconds} 秒").replace("{seconds}", String(Math.round(ms / 1000)));
  return t("{minutes} 分钟").replace("{minutes}", (ms / 60_000).toFixed(1));
}

/**
 * Read-only local metrics panel (differentiation-visibility FR-008). Every value
 * lives on this machine in versioned storage; nothing here is uploaded.
 */
export function MetricsPanel() {
  const t = useT();
  const metrics = useSyncExternalStore(
    subscribeLocalMetrics,
    getLocalMetrics,
    getLocalMetrics,
  );
  const backends = Object.entries(metrics.backends).sort(
    (left, right) => right[1] - left[1],
  );

  return (
    <div className="space-y-4 text-sm">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <BarChart3 className="h-4 w-4 text-muted-foreground" />
          {t("本地指标")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            "只保存在本机的摘要计数，不包含密钥、消息正文或文件内容，也不会自动上传。",
          )}
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
        <div className="rounded-md border border-border p-2">
          <dt className="text-muted-foreground">{t("首次成功任务耗时")}</dt>
          <dd className="mt-1 font-medium">
            {formatDuration(metrics.firstTaskMs, t)}
          </dd>
        </div>
        <div className="rounded-md border border-border p-2">
          <dt className="text-muted-foreground">{t("完成任务")}</dt>
          <dd className="mt-1 font-medium">
            {metrics.turnsCompleted} ({t("失败")} {metrics.turnsFailed})
          </dd>
        </div>
        <div className="rounded-md border border-border p-2">
          <dt className="text-muted-foreground">{t("新建会话")}</dt>
          <dd className="mt-1 font-medium">{metrics.sessionsCreated}</dd>
        </div>
        <div className="rounded-md border border-border p-2">
          <dt className="text-muted-foreground">{t("审批通过 / 拒绝")}</dt>
          <dd className="mt-1 font-medium">
            {metrics.approvalsAllowed} / {metrics.approvalsDenied}
          </dd>
        </div>
        <div className="rounded-md border border-border p-2">
          <dt className="text-muted-foreground">{t("Token 与估算成本")}</dt>
          <dd className="mt-1 font-medium">
            {metrics.totalTokens.toLocaleString()} ·{" "}
            {metrics.costKnown ? formatCost(metrics.costUsd) : t("未估算")}
          </dd>
        </div>
        <div className="rounded-md border border-border p-2">
          <dt className="text-muted-foreground">{t("协作任务")}</dt>
          <dd className="mt-1 font-medium">{metrics.collaborationTasks}</dd>
        </div>
      </dl>

      <div>
        <p className="text-xs font-medium">{t("后端使用分布")}</p>
        {backends.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {t("暂无数据")}
          </p>
        ) : (
          <ul className="mt-1 space-y-0.5 text-xs">
            {backends.map(([id, count]) => (
              <li key={id} className="flex justify-between gap-2">
                <span className="font-mono">{id}</span>
                <span>{count}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <button
        type="button"
        onClick={() => {
          if (window.confirm(t("清除本机使用指标？"))) {
            clearLocalMetrics();
          }
        }}
        className="rounded-md border border-border px-3 py-1.5 text-xs"
      >
        {t("清除本地指标")}
      </button>
    </div>
  );
}
