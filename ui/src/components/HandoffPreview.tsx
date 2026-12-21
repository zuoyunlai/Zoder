import { useT } from "../i18n";
import type { HandoffSeed, HandoffTargetOption } from "../handoffSeed";

export interface HandoffPreviewProps {
  seed: HandoffSeed;
  sourceTitle: string;
  targetBackendName: string;
  targets?: HandoffTargetOption[];
  selectedTargetId?: string;
  onTargetChange?: (backendId: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Lossy cross-backend handoff preview (P3 T044). The seed is explicit and
 * user-confirmed; the source thread is kept untouched.
 */
export function HandoffPreview({
  seed,
  sourceTitle,
  targetBackendName,
  targets = [],
  selectedTargetId,
  onTargetChange,
  onConfirm,
  onCancel,
}: HandoffPreviewProps) {
  const t = useT();
  return (
    <div
      role="dialog"
      aria-label={t("跨后端接力预览")}
      className="space-y-2 rounded-md border border-border p-3 text-sm"
    >
      <div>
        <h3 className="font-medium">{t("跨后端接力预览")}</h3>
        <p className="text-xs text-muted-foreground">
          {t("有损：仅包含用户与助手文本，不含推理、工具输出和附件；源线程 {source} 会保留。").replace(
            "{source}",
            sourceTitle,
          )}
        </p>
        {targets.length > 1 && onTargetChange ? (
          <label className="flex items-center gap-2 text-xs">
            <span>{t("目标后端")}</span>
            <select
              aria-label={t("目标后端")}
              value={selectedTargetId ?? targets[0]?.backendId ?? ""}
              onChange={(event) => onTargetChange(event.target.value)}
              className="rounded border border-input bg-background px-1.5 py-0.5"
            >
              {targets.map((target) => (
                <option key={target.backendId} value={target.backendId}>
                  {target.backendName}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {t("目标后端：{backend}；包含 {included} 条消息，丢弃 {dropped} 条，省略 {attachments} 个附件。")
            .replace("{backend}", targetBackendName)
            .replace("{included}", String(seed.includedMessages))
            .replace("{dropped}", String(seed.droppedMessages))
            .replace("{attachments}", String(seed.omittedAttachments))}
        </p>
      </div>
      <pre
        aria-label={t("接力种子预览")}
        className="max-h-64 overflow-auto whitespace-pre-wrap rounded border border-border bg-background p-2 font-mono text-xs"
      >
        {seed.text}
      </pre>
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded border border-border px-2 py-1 text-xs"
        >
          {t("取消")}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className="rounded bg-primary px-2 py-1 text-xs text-primary-foreground"
        >
          {t("确认在新后端线程继续")}
        </button>
      </div>
    </div>
  );
}
