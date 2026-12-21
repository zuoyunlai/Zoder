import { useCallback, useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { translate, useLanguage, useT } from "../../i18n";
import { useFeature } from "../../features";
import { listBackends } from "../../backendAdmin";
import type { BackendProfile } from "../../backendProfiles";
import {
  DEFAULT_DELEGATE_LIMITS,
  getOrchestrationPolicy,
  parsePolicyModels,
  setOrchestrationPolicy,
  type DelegateLimits,
  type DelegatePolicyTarget,
} from "../../orchestrationPolicy";

type RowState = {
  profile: BackendProfile;
  trusted: boolean;
  delegable: boolean;
  models: string;
};

const BUNDLED_ID = "bundled";

function rowsFromPolicy(
  profiles: BackendProfile[],
  targets: DelegatePolicyTarget[],
): RowState[] {
  const byId = new Map(targets.map((target) => [target.backendId, target]));
  const all = profiles.some((profile) => profile.id === BUNDLED_ID)
    ? profiles
    : [
        {
          id: BUNDLED_ID,
          name: "内置后端",
          transport: { kind: "bundled" as const },
        },
        ...profiles,
      ];
  return all.map((profile) => {
    const existing = byId.get(profile.id);
    const trusted = profile.id === BUNDLED_ID || Boolean(profile.trustedHash);
    return {
      profile,
      trusted,
      delegable: trusted && Boolean(existing?.delegable),
      models: existing?.models.join(", ") ?? "",
    };
  });
}

/** Opt-in per-backend delegation switches for Zoder MCP `delegate_task`. */
export function OrchestrationPolicySettings() {
  const t = useT();
  const lang = useLanguage();
  const zoderMcpEnabled = useFeature("ZoderMcp");
  const [rows, setRows] = useState<RowState[]>([]);
  const [extra, setExtra] = useState<DelegatePolicyTarget[]>([]);
  const [limits, setLimits] = useState<DelegateLimits>(DEFAULT_DELEGATE_LIMITS);
  const [allowCrossBackendThreads, setAllowCrossBackendThreads] =
    useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    if (!isTauri()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [list, policy] = await Promise.all([
        listBackends(),
        getOrchestrationPolicy(),
      ]);
      setRows(rowsFromPolicy(list.profiles ?? [], policy.targets ?? []));
      setLimits(policy.limits ?? DEFAULT_DELEGATE_LIMITS);
      setAllowCrossBackendThreads(Boolean(policy.allowCrossBackendThreads));
    } catch (cause) {
      setError(
        translate(
          "委派策略加载失败：{message}",
          { message: cause instanceof Error ? cause.message : String(cause) },
          lang,
        ),
      );
    } finally {
      setLoading(false);
    }
  }, [lang]);

  useEffect(() => {
    void load();
  }, [load]);

  function updateRow(backendId: string, patch: Partial<RowState>) {
    setSaved(false);
    setRows((current) =>
      current.map((row) =>
        row.profile.id === backendId ? { ...row, ...patch } : row,
      ),
    );
  }

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const profileIds = new Set(rows.map((row) => row.profile.id));
      const targets: DelegatePolicyTarget[] = [
        ...rows.map((row) => ({
          backendId: row.profile.id,
          trusted: row.trusted,
          enabled: true,
          delegable: row.trusted && row.delegable,
          models: parsePolicyModels(row.models),
        })),
        ...extra.filter((target) => !profileIds.has(target.backendId)),
      ];
      const policy = await setOrchestrationPolicy(
        targets,
        limits,
        allowCrossBackendThreads,
      );
      setExtra(policy.targets ?? []);
      setRows(rowsFromPolicy(rows.map((row) => row.profile), policy.targets ?? []));
      setLimits(policy.limits ?? limits);
      setAllowCrossBackendThreads(
        Boolean(policy.allowCrossBackendThreads ?? allowCrossBackendThreads),
      );
      setSaved(true);
    } catch (cause) {
      setError(
        translate(
          "委派策略保存失败：{message}",
          { message: cause instanceof Error ? cause.message : String(cause) },
          lang,
        ),
      );
    } finally {
      setSaving(false);
    }
  }

  if (!zoderMcpEnabled) return null;

  return (
    <section className="mt-6 space-y-3 rounded-lg border border-border/70 p-4">
      <div>
        <h3 className="text-sm font-semibold">{t("后端委派策略")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("控制哪些后端可以被 Zoder MCP 委派任务；默认全部关闭。")}
        </p>
      </div>
      {loading ? (
        <p className="text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : (
        <div className="space-y-3">
          <div className="space-y-2 rounded border border-border/60 p-3">
            <p className="text-xs font-medium">{t("委派上限")}</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  ["maxChildren", "最大子线程数", 1, 32],
                  ["maxDepth", "最大委派深度", 1, 8],
                  ["maxConcurrency", "最大并发委派数", 1, 16],
                ] as const
              ).map(([key, label, min, max]) => (
                <label key={key} className="block text-xs">
                  <span className="text-muted-foreground">{t(label)}</span>
                  <input
                    type="number"
                    min={min}
                    max={max}
                    aria-label={t(label)}
                    className="mt-1 w-full rounded border border-border bg-background px-2 py-1 text-sm"
                    value={limits[key]}
                    onChange={(event) => {
                      setSaved(false);
                      setLimits((current) => ({
                        ...current,
                        [key]: Number(event.target.value),
                      }));
                    }}
                  />
                </label>
              ))}
            </div>
          </div>
          <label className="flex items-start gap-2 rounded border border-border/60 p-3 text-xs">
            <input
              type="checkbox"
              checked={allowCrossBackendThreads}
              aria-label={t("允许跨后端线程操作")}
              onChange={(event) => {
                setSaved(false);
                setAllowCrossBackendThreads(event.target.checked);
              }}
            />
            <span>
              <span className="font-medium">{t("允许跨后端线程操作")}</span>
              <span className="mt-0.5 block text-muted-foreground">
                {t(
                  "允许 Zoder MCP 对子线程树中其他后端的线程执行读取、发送与中断；默认关闭，仅限本线程子树。",
                )}
              </span>
            </span>
          </label>
          {rows.map((row) => (
            <div
              key={row.profile.id}
              className="space-y-2 rounded border border-border/60 p-3"
            >
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm font-medium">{row.profile.name}</span>
                <label className="flex items-center gap-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={row.delegable}
                    disabled={!row.trusted}
                    aria-label={t("允许被委派")}
                    onChange={(event) =>
                      updateRow(row.profile.id, {
                        delegable: event.target.checked,
                      })
                    }
                  />
                  {t("允许被委派")}
                </label>
                {!row.trusted ? (
                  <span className="text-xs text-muted-foreground">
                    {t("需要先确认后端命令指纹")}
                  </span>
                ) : null}
              </div>
              <label className="block text-xs">
                <span className="text-muted-foreground">
                  {t("可委派模型（逗号分隔，留空表示不限）")}
                </span>
                <input
                  type="text"
                  className="mt-1 w-full rounded border border-border bg-background px-2 py-1 text-sm"
                  value={row.models}
                  aria-label={t("可委派模型")}
                  onChange={(event) =>
                    updateRow(row.profile.id, { models: event.target.value })
                  }
                />
              </label>
            </div>
          ))}
          {rows.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("没有可配置的后端")}
            </p>
          ) : null}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || rows.length === 0}
              className="rounded bg-primary px-3 py-1.5 text-xs text-primary-foreground disabled:opacity-50"
            >
              {saving ? t("保存中…") : t("保存委派策略")}
            </button>
            {saved ? (
              <span className="text-xs text-muted-foreground">
                {t("已保存委派策略")}
              </span>
            ) : null}
          </div>
        </div>
      )}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
