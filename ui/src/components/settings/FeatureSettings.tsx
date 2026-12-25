import { useState } from "react";
import { errorText as errorMessage } from "../../errors";
import { Puzzle, SlidersHorizontal } from "lucide-react";
import { selectBackend } from "../../backendAdmin";
import { extensionRegistry } from "../../extensionPoints/registry";
import { setExtensionDisabled } from "../../extensionPoints/disabled";
import { useT } from "../../i18n";
import { logError } from "../../log";
import { BUNDLED_BACKEND_ID } from "../../workspace";
import {
  FEATURE_DEFINITIONS,
  setFeatureEnabled,
  syncFeatureFlagsToBackend,
  useFeature,
  type FeatureGroup,
  type FeatureId,
} from "../../features";

const GROUP_ORDER: FeatureGroup[] = ["recommended", "advanced", "experimental"];

const GROUP_COPY: Record<FeatureGroup, { label: string; hint: string }> = {
  recommended: {
    label: "推荐",
    hint: "推荐的差异化能力与日常功能，默认开启。",
  },
  advanced: {
    label: "高级",
    hint: "需要额外配置或注意影响的高级能力，按需开启。",
  },
  experimental: {
    label: "实验",
    hint: "仍在完善中的能力，可能出现行为变化。",
  },
};

const EXTENSION_LABELS: Record<string, string> = {
  "core.subagent-tasks": "子代理任务卡",
  "core.diff": "工具 diff",
  "core.files": "右栏：文件",
  "core.content": "右栏：内容",
  "core.symbols": "右栏：符号",
  "core.preview": "右栏：预览",
};

function FeatureRow({
  feature,
  onToggle,
}: {
  feature: (typeof FEATURE_DEFINITIONS)[number];
  onToggle: (id: FeatureId, enabled: boolean) => void;
}) {
  const t = useT();
  const enabled = useFeature(feature.id);

  return (
    <label className="flex items-start gap-3 rounded-md border border-border bg-background/60 p-3 text-sm">
      <input
        type="checkbox"
        checked={enabled}
        onChange={(event) => onToggle(feature.id, event.target.checked)}
        aria-label={t(feature.label)}
        className="mt-0.5"
      />
      <span>
        <span className="block font-medium">{t(feature.label)}</span>
        <span className="block text-xs text-muted-foreground">
          {t(feature.description)}
        </span>
        <span className="block text-[11px] text-muted-foreground">
          {t("立即生效；开启后仍受工作区信任、命令审批与密钥规则约束。")}
        </span>
      </span>
    </label>
  );
}

export function FeatureSettings() {
  const t = useT();
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const extensions = extensionRegistry.list();
  const disabled = new Set(extensionRegistry.disabled());

  function toggleExtension(id: string, enabled: boolean) {
    setExtensionDisabled(id, !enabled);
    setVersion((value) => value + 1);
  }

  /**
   * Turning `ExternalBackend` off hides the backend section, so the runtime must
   * already be on the bundled backend — otherwise an external process keeps
   * running with no way to see it. Fail closed: if the switch back fails, the
   * flag stays on and the reason is shown (TECH.md:229-232).
   */
  async function toggleFeature(id: FeatureId, enabled: boolean) {
    setError(null);
    if (id === "ExternalBackend" && !enabled) {
      try {
        await selectBackend(BUNDLED_BACKEND_ID);
      } catch (switchError) {
        logError("disable-external-backend", switchError);
        setError(
          t("无法切换到 goose（内置）：{message}；外部后端开关保持开启。", {
            message: errorMessage(switchError),
          }),
        );
        return;
      }
    }
    setFeatureEnabled(id, enabled);
    try {
      await syncFeatureFlagsToBackend();
    } catch (syncError) {
      logError("feature-sync", syncError);
      setError(
        t("无法同步功能开关到后端：{message}", {
          message: errorMessage(syncError),
        }),
      );
    }
  }

  return (
    <div className="space-y-3" data-version={version}>
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
          {t("功能开关")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("高风险功能可在此关闭；关闭后立即生效。")}
        </p>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {GROUP_ORDER.map((group) => {
        const features = FEATURE_DEFINITIONS.filter(
          (feature) => feature.group === group,
        );
        if (features.length === 0) return null;
        return (
          <section
            key={group}
            aria-label={t(GROUP_COPY[group].label)}
            className="space-y-2"
          >
            <div>
              <h4 className="text-xs font-medium text-muted-foreground">
                {t(GROUP_COPY[group].label)}
              </h4>
              <p className="text-xs text-muted-foreground">
                {t(GROUP_COPY[group].hint)}
              </p>
            </div>
            {features.map((feature) => (
              <FeatureRow
                key={feature.id}
                feature={feature}
                onToggle={(id, enabled) => void toggleFeature(id, enabled)}
              />
            ))}
          </section>
        );
      })}
      {extensions.length > 0 ? (
        <div className="space-y-2 border-t border-border pt-3">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <Puzzle className="h-4 w-4 text-muted-foreground" />
            {t("扩展点")}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t("按扩展点禁用工具卡或右栏的渲染块；关闭后立即生效。")}
          </p>
          {extensions.map((extension) => {
            const label = EXTENSION_LABELS[extension.id] ?? extension.id;
            const enabled = !disabled.has(extension.id);
            return (
              <label
                key={extension.id}
                className="flex items-center justify-between gap-3 rounded-md border border-border p-2 text-sm"
              >
                <span className="min-w-0">
                  <span className="block">{t(label)}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    {extension.point}
                  </span>
                </span>
                <input
                  type="checkbox"
                  aria-label={t(label)}
                  checked={enabled}
                  onChange={(event) =>
                    toggleExtension(extension.id, event.target.checked)
                  }
                  className="mt-0.5"
                />
              </label>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
