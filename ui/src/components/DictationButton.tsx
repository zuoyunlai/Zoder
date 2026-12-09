import { AudioLines, Square } from "lucide-react";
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
  const accessibleLabel = busy ? t("处理中…") : label;
  const title = recording
    ? t("正在录音；停止后转为文字并填入输入框")
    : (message ?? label);

  if (!enabled) return null;

  return (
    <>
      <button
        type="button"
        aria-pressed={recording}
        aria-label={accessibleLabel}
        title={title}
        disabled={busy}
        onClick={onToggle}
        className={`ml-1 flex h-8 w-8 items-center justify-center rounded-full transition-colors disabled:opacity-50 ${
          recording
            ? "bg-destructive/10 text-destructive"
            : "text-muted-foreground hover:bg-accent hover:text-foreground"
        }`}
      >
        {recording ? (
          <Square className="h-3.5 w-3.5" />
        ) : (
          <AudioLines className="h-4 w-4" />
        )}
      </button>
      {message ? (
        <span role="alert" className="sr-only">
          {message}
        </span>
      ) : null}
    </>
  );
}
