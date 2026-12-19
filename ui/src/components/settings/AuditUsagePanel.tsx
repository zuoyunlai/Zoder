import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { useT } from "../../i18n";
import { useAppStore } from "../../state/store";
import { formatCost } from "../../usage";
import { getAuditStats, type AuditBackendStats } from "../../backendAdmin";

export interface AuditUsageBackend {
  id: string;
  name: string;
}

/**
 * Per-backend usage and method-level audit statistics (P4 T048 / FR-019).
 * Backends without reported usage are shown as unavailable, never estimated;
 * audit rows contain only method names and counts.
 */
export function AuditUsagePanel({ backends }: { backends: AuditUsageBackend[] }) {
  const t = useT();
  const usageByBackend = useAppStore((state) => state.usageByBackend);
  const [stats, setStats] = useState<AuditBackendStats[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    void getAuditStats()
      .then((rows) => {
        if (!cancelled) setStats(rows ?? []);
      })
      .catch((loadError) => {
        if (!cancelled) setError(String(loadError));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const ids = Array.from(
    new Set([
      ...backends.map((backend) => backend.id),
      ...Object.keys(usageByBackend ?? {}),
      ...stats.map((row) => row.backendId),
    ]),
  );
  const nameOf = (id: string) =>
    backends.find((backend) => backend.id === id)?.name ?? id;
  const usageOf = (id: string) => usageByBackend?.[id];
  return (
    <section className="space-y-3 rounded-md border border-border p-3 text-xs">
      <h3 className="text-sm font-medium">{t("按后端用量与审计")}</h3>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      {ids.length === 0 ? (
        <p className="text-muted-foreground">{t("暂无后端数据")}</p>
      ) : (
        <ul className="space-y-2">
          {ids.map((id) => {
            const usage = usageOf(id);
            const audit = stats.find((row) => row.backendId === id);
            return (
              <li key={id} className="rounded border border-border p-2">
                <p className="font-medium">{nameOf(id)}</p>
                <p className="text-muted-foreground">
                  {usage?.hasData
                    ? t("tokens {total} · 成本 {cost}").replace(
                        "{total}",
                        usage.totals.total.toLocaleString(),
                      ).replace("{cost}", formatCost(usage.totals.cost))
                    : t("无用量数据")}
                </p>
                <div className="mt-1">
                  {audit && audit.methods.length > 0 ? (
                    <ul>
                      {audit.methods.map((row) => (
                        <li key={row.method} className="flex justify-between gap-2 font-mono">
                          <span>{row.method}</span>
                          <span>{row.count}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-muted-foreground">{t("无审计记录")}</p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
