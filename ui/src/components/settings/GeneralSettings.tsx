import { Languages } from "lucide-react";
import { getPlatformCapabilities } from "../../platform/policy";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { setLanguage, useLanguage, useT } from "../../i18n";
import {
  CHAT_WIDTH_OPTIONS,
  DEFAULT_CHAT_WIDTH,
  FONT_SIZE_OPTIONS,
  setChatWidth,
  setExportFormat,
  setFontSize,
  setShowThinking,
  useChatWidth,
  useExportFormat,
  useFontSize,
  useShowThinking,
} from "../../preferences";

export function GeneralSettings() {
  const t = useT();
  const language = useLanguage();
  const chatWidth = useChatWidth();
  const fontSize = useFontSize();
  const exportFormat = useExportFormat();
  const showThinking = useShowThinking();

  function resetAppearance() {
    if (!window.confirm(`${t("恢复默认设置")}?`)) return;
    setChatWidth(DEFAULT_CHAT_WIDTH);
    setFontSize("default");
    setShowThinking(false);
    setExportFormat("markdown");
  }

  async function resetWindow() {
    if (!getPlatformCapabilities().desktop) return;
    try {
      const window = getCurrentWindow();
      await window.setSize(new LogicalSize(1000, 700));
      await window.center();
    } catch {
      // The window API may be unavailable in browser previews.
    }
  }

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Languages className="h-4 w-4 text-muted-foreground" />
          {t("语言")}
        </h3>
        <p className="text-xs text-muted-foreground">
          {t("界面语言，默认中文。")}
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            aria-pressed={language === "zh"}
            onClick={() => setLanguage("zh")}
            className={`rounded-md border px-4 py-1.5 text-sm ${
              language === "zh"
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border"
            }`}
          >
            中文
          </button>
          <button
            type="button"
            aria-pressed={language === "en"}
            onClick={() => setLanguage("en")}
            className={`rounded-md border px-4 py-1.5 text-sm ${
              language === "en"
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border"
            }`}
          >
            English
          </button>
        </div>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">{t("聊天宽度")}</p>
        <p className="text-xs text-muted-foreground">
          {t("聊天内容和输入框居中显示；自适应为占满可用宽度。")}
        </p>
        <select
          aria-label={t("聊天宽度")}
          value={chatWidth === null ? "auto" : String(chatWidth)}
          onChange={(event) =>
            setChatWidth(
              event.target.value === "auto"
                ? null
                : Number(event.target.value),
            )
          }
          className="w-full max-w-xs rounded-md border border-input bg-background p-2 text-sm"
        >
          {CHAT_WIDTH_OPTIONS.map((option) => (
            <option
              key={option.label}
              value={option.value === null ? "auto" : String(option.value)}
            >
              {t(option.label)}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">{t("字号")}</p>
        <div className="flex flex-wrap gap-2">
          {FONT_SIZE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={fontSize === option.value}
              onClick={() => setFontSize(option.value)}
              className={`rounded-md border px-4 py-1.5 text-sm ${
                fontSize === option.value
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border"
              }`}
            >
              {t(option.label)}
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={showThinking}
            onChange={(event) => setShowThinking(event.target.checked)}
          />
          {t("默认展开思考过程")}
        </label>
        <p className="text-xs text-muted-foreground">
          {t("关闭时思考内容折叠显示，点击「思考过程」展开。")}
        </p>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">{t("导出格式")}</p>
        <p className="text-xs text-muted-foreground">
          {t("会话导出为 Markdown 或 JSON 文件。")}
        </p>
        <select
          aria-label={t("导出格式")}
          value={exportFormat}
          onChange={(event) =>
            setExportFormat(event.target.value as "markdown" | "json")
          }
          className="w-full max-w-xs rounded-md border border-input bg-background p-2 text-sm"
        >
          <option value="markdown">Markdown</option>
          <option value="json">JSON</option>
        </select>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          onClick={resetAppearance}
          className="rounded-md border border-border px-3 py-1.5 text-sm"
        >
          {t("恢复默认设置")}
        </button>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">{t("窗口")}</p>
        <p className="text-xs text-muted-foreground">
          {t("窗口移动到屏幕外或尺寸异常时，可恢复默认大小并居中。")}
        </p>
        <button
          type="button"
          onClick={() => void resetWindow()}
          className="rounded-md border border-border px-3 py-1.5 text-sm"
        >
          {t("重置窗口大小与位置")}
        </button>
      </div>
    </div>
  );
}
