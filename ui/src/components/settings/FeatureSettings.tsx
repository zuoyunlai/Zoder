import { useState } from "react";
import { Puzzle, SlidersHorizontal } from "lucide-react";
import { extensionRegistry } from "../../extensionPoints/registry";
import { setExtensionDisabled } from "../../extensionPoints/disabled";
import { useT } from "../../i18n";
import {
  FEATURE_DEFINITIONS,
  setFeatureEnabled,
  useFeature,
} from "../../features";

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
}: {
  feature: (typeof FEATURE_DEFINITIONS)[number];
}) {
  const t = useT();
  const enabled = useFeature(feature.id);

  return (
    <label className="flex items-start gap-3 rounded-md border border-border bg-background/60 p-3 text-sm">
      <input
        type="checkbox"
        checked={enabled}
        onChange={(event) =>
          setFeatureEnabled(feature.id, event.target.checked)
        }
        aria-label={t(feature.label)}
        className="mt-0.5"
      />
      <span>
        <span className="block font-medium">{t(feature.label)}</span>
        <span className="block text-xs text-muted-foreground">
          {t(feature.description)}
        </span>
      </span>
    </label>
  );
}

export function FeatureSettings() {
  const t = useT();
  const [version, setVersion] = useState(0);
  const extensions = extensionRegistry.list();
  const disabled = new Set(extensionRegistry.disabled());

  function toggleExtension(id: string, enabled: boolean) {
    setExtensionDisabled(id, !enabled);
    setVersion((value) => value + 1);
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
      {FEATURE_DEFINITIONS.map((feature) => (
        <FeatureRow key={feature.id} feature={feature} />
      ))}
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
