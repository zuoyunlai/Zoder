import { Languages } from "lucide-react";
import { setLanguage, useLanguage, useT } from "../../i18n";

export function GeneralSettings() {
  const language = useLanguage();
  const t = useT();

  return (
    <div className="space-y-4">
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
  );
}
