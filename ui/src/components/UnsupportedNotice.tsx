import { useCapability, type CapabilityId } from "../backendCapabilities";
import { useT } from "../i18n";

/**
 * Visible counterpart of the capability gate (FR-007): settings pages and
 * entry points that are hidden for the active backend can explain why instead
 * of failing silently. `"unknown"` renders nothing — an unproven capability is
 * still attempted, exactly as before the gate existed.
 */
export function UnsupportedNotice({
  capability,
}: {
  capability: CapabilityId;
}) {
  const t = useT();
  const availability = useCapability(capability);
  if (availability !== "off") return null;

  return (
    <div
      role="status"
      className="rounded-md border border-border bg-background/60 px-3 py-2 text-xs text-muted-foreground"
    >
      <p className="font-medium text-foreground">
        {t("当前后端不支持该功能")}
      </p>
      <p className="mt-0.5">{t("切换到支持该功能的后端后可用")}</p>
    </div>
  );
}
