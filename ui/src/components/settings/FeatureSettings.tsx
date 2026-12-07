import { SlidersHorizontal } from "lucide-react";
import { useT } from "../../i18n";
import {
  FEATURE_DEFINITIONS,
  setFeatureEnabled,
  useFeature,
} from "../../features";

function FeatureRow({
  feature,
}: {
  feature: (typeof FEATURE_DEFINITIONS)[number];
}) {
  const t = useT();
  const enabled = useFeature(feature.id);

  return (
    <label className="flex items-start gap-3 rounded-md border border-border p-3 text-sm">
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

  return (
    <div className="space-y-3">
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
    </div>
  );
}
