import { Mic, Square } from "lucide-react";
import { useT } from "../i18n";
import { useFeature } from "../features";

export interface DictationButtonProps {
  recording: boolean;
  busy: boolean;
  message: string | null;
  onToggle: () => void;
}

export function DictationButton({
  recording,
  busy,
  message,
  onToggle,
}: DictationButtonProps) {
  const t = useT();
  const enabled = useFeature("Dictation");
  const label = recording ? t("停止听写") : t("语音输入");

  if (!enabled) return null;

  return (
    <div className="mx-auto flex w-full items-center gap-2 px-4 pb-1 text-xs">
      <button
        type="button"
        aria-pressed={recording}
        aria-label={busy ? t("处理中…") : label}
        disabled={busy}
        onClick={onToggle}
        className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors disabled:opacity-50 ${
          recording
            ? "border-destructive/50 bg-destructive/10 text-destructive"
            : "border-border text-muted-foreground hover:text-foreground"
        }`}
      >
        {recording ? (
          <Square className="h-3 w-3" />
        ) : (
          <Mic className="h-3.5 w-3.5" />
        )}
        {busy ? t("处理中…") : label}
      </button>
      {recording ? (
        <span className="text-muted-foreground">
          {t("正在录音；停止后转为文字并填入输入框")}
        </span>
      ) : message ? (
        <span role="alert" className="text-destructive">
          {message}
        </span>
      ) : null}
    </div>
  );
}
