import { useFeature } from "../features";
import { useT } from "../i18n";
import { cleanTerminalOutput } from "../terminalBackend";

/**
 * Terminal-hosted backend view (Phase 5 T053): shows the visible raw terminal
 * (where CLI prompts are answered) beside the cleansed transcript, and labels
 * structured capabilities as unsupported. Hidden when TerminalBackend is off.
 */
export type TerminalBackendProfileOption = {
  id: string;
  name: string;
};

export function TerminalBackendView({
  rawOutput,
  onInput,
  onContinueInChat,
  profiles = [],
  selectedProfileId,
  onSelectProfile,
  onStart,
  onStop,
  busy = false,
  statusText,
  error,
}: {
  rawOutput: string;
  onInput?: (text: string) => void;
  onContinueInChat?: () => void;
  profiles?: TerminalBackendProfileOption[];
  selectedProfileId?: string;
  onSelectProfile?: (profileId: string) => void;
  onStart?: () => void;
  onStop?: () => void;
  busy?: boolean;
  statusText?: string;
  error?: string | null;
}) {
  const t = useT();
  const enabled = useFeature("TerminalBackend");
  if (!enabled) return null;
  const transcript = cleanTerminalOutput(rawOutput);
  return (
    <section className="space-y-2 rounded-md border border-border p-3 text-xs">
      <h3 className="text-sm font-medium">{t("终端托管后端")}</h3>
      {profiles.length > 0 || onStart || onStop ? (
        <div className="flex flex-wrap items-center gap-2">
          {profiles.length > 0 ? (
            <select
              aria-label={t("选择终端托管后端")}
              value={selectedProfileId ?? ""}
              onChange={(event) => onSelectProfile?.(event.target.value)}
              className="rounded border border-input bg-background px-2 py-1 text-xs"
            >
              {profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
          ) : null}
          {onStart ? (
            <button
              type="button"
              disabled={busy}
              onClick={onStart}
              className="rounded border border-border px-2 py-0.5 text-xs disabled:opacity-50"
            >
              {t("启动终端托管后端")}
            </button>
          ) : null}
          {onStop ? (
            <button
              type="button"
              disabled={busy}
              onClick={onStop}
              className="rounded border border-border px-2 py-0.5 text-xs disabled:opacity-50"
            >
              {t("停止终端托管后端")}
            </button>
          ) : null}
          {statusText ? (
            <span role="status" className="text-xs text-muted-foreground">
              {statusText}
            </span>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <p role="note" className="text-muted-foreground">
        {t("终端托管：不支持结构化审批卡、能力探测与工具卡；请在下方原始终端中直接回答 CLI 提示。")}
      </p>
      <div className="grid gap-2 md:grid-cols-2">
        <div>
          <h4 className="font-medium">{t("清洗后的对话转录")}</h4>
          <pre aria-label={t("清洗后的对话转录")} className="max-h-40 overflow-auto rounded border border-border bg-background p-2 whitespace-pre-wrap">
            {transcript}
          </pre>
        </div>
        <div>
          <h4 className="font-medium">{t("可见的原始终端")}</h4>
          <pre aria-label={t("可见的原始终端")} className="max-h-40 overflow-auto rounded border border-border bg-background p-2 whitespace-pre-wrap">
            {rawOutput}
          </pre>
          {onInput ? (
            <input
              aria-label={t("终端输入")}
              className="mt-1 w-full rounded border border-input bg-background px-1.5 py-0.5 font-mono"
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  onInput(`${event.currentTarget.value}\r`);
                  event.currentTarget.value = "";
                }
              }}
            />
          ) : null}
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {t("能力层级：终端托管（降级）；结构化能力：ACP")}
      </p>
      {onContinueInChat ? (
        <button
          type="button"
          onClick={onContinueInChat}
          className="rounded border border-border px-2 py-0.5 text-xs"
        >
          {t("在对话中继续（有损）")}
        </button>
      ) : null}
    </section>
  );
}
