import { useT } from "../i18n";
import type { ContinuationSeed, ContinuationTarget } from "../continuation";

export interface ContinuationPreviewProps {
  seed: ContinuationSeed;
  sourceLabel: string;
  target: ContinuationTarget;
  unsupportedReason?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Lossy "continue in terminal/chat" preview (T054); source session is kept. */
export function ContinuationPreview({
  seed,
  sourceLabel,
  target,
  unsupportedReason,
  onConfirm,
  onCancel,
}: ContinuationPreviewProps) {
  const t = useT();
  const disabled = Boolean(unsupportedReason);
  return (
    <div
      role="dialog"
      aria-label={t("有损续接预览")}
      className="space-y-2 rounded-md border border-border p-3 text-sm"
    >
      <h3 className="font-medium">{t("有损续接预览")}</h3>
      <p className="text-xs text-muted-foreground">
        {t("有损：仅复制裁剪后的可移植内容，原会话 {source} 会保留。").replace(
          "{source}",
          sourceLabel,
        )}
      </p>
      <p className="text-xs text-muted-foreground">
        {t("目标：{target}（{kind}）").replace("{target}", target.name).replace(
          "{kind}",
          target.kind === "terminal" ? t("终端托管") : t("对话"),
        )}
      </p>
      {unsupportedReason ? (
        <p role="alert" className="text-xs text-destructive">
          {t(unsupportedReason)}
        </p>
      ) : null}
      <pre
        aria-label={t("续接种子预览")}
        className="max-h-56 overflow-auto whitespace-pre-wrap rounded border border-border bg-background p-2 font-mono text-xs"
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
          disabled={disabled}
          onClick={onConfirm}
          className="rounded bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50"
        >
          {t("确认继续（有损）")}
        </button>
      </div>
    </div>
  );
}
