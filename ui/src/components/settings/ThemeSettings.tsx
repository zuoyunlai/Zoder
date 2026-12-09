import { useId, useState } from "react";
import { Check, Monitor, Moon, Palette, Sun } from "lucide-react";
import { useT, useLanguage } from "../../i18n";
import { applyTheme, clearTheme } from "../../theme/apply";
import type { ThemeImportResult } from "../../theme/import";
import { normalizeTheme } from "../../theme/import";
import { localizeThemeIssue } from "../../theme/issues";
import { fetchThemeFromUrl, isThemeUrl } from "../../theme/link";
import {
  applyPalette,
  loadPalette,
  PALETTES,
  savePalette,
  type PaletteId,
} from "../../theme/palette";
import {
  applyThemeMode,
  loadThemeMode,
  resolveThemeMode,
  saveThemeMode,
  type ThemeMode,
} from "../../theme/mode";
import { loadTheme, removeTheme, saveTheme } from "../../theme/storage";
import { serializeTheme, themeFileName } from "../../theme/share";
import { ThemeValidationError } from "../../theme/validate";

const MODES = [
  { id: "light", label: "浅色", icon: Sun },
  { id: "dark", label: "深色", icon: Moon },
  { id: "system", label: "跟随系统", icon: Monitor },
] as const;

export function ThemeSettings() {
  const t = useT();
  const language = useLanguage();
  const textareaId = useId();
  const [json, setJson] = useState("");
  const [issues, setIssues] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [mode, setMode] = useState<ThemeMode>(() => loadThemeMode());
  const [palette, setPalette] = useState<PaletteId>(() => loadPalette());
  const [hasCustom, setHasCustom] = useState(() => loadTheme() !== null);

  function changePalette(next: PaletteId) {
    if (hasCustom) {
      if (
        !window.confirm(
          t("切换内置配色会清除当前自定义主题，确定继续？"),
        )
      ) {
        return;
      }
      removeTheme();
      clearTheme();
      setHasCustom(false);
    }
    setPalette(next);
    savePalette(next);
    applyPalette(next);
    setMessage(
      t("已切换配色：{name}", {
        name: t(PALETTES.find((item) => item.id === next)?.label ?? next),
      }),
    );
  }

  function changeMode(next: ThemeMode) {
    setMode(next);
    saveThemeMode(next);
    applyThemeMode(next);
  }

  async function copyTheme() {
    const theme = loadTheme();
    if (!theme) {
      setMessage(t("还没有保存的主题"));
      return;
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(theme, null, 2));
      setMessage(t("已复制当前主题"));
    } catch {
      setMessage(t("复制失败"));
    }
  }

  function exportThemeFile() {
    const theme = loadTheme();
    if (!theme) {
      setMessage(t("还没有保存的主题"));
      return;
    }
    const blob = new Blob([serializeTheme(theme)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = themeFileName(theme);
    link.click();
    URL.revokeObjectURL(url);
    setMessage(t("已导出主题文件"));
  }

  async function pasteTheme() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        setMessage(t("剪贴板为空"));
        return;
      }
      setJson(text);
      setIssues([]);
      setMessage(null);
    } catch {
      setMessage(t("无法读取剪贴板"));
    }
  }

  async function apply() {
    const text = json.trim();
    const fromLink = isThemeUrl(text);
    setBusy(true);
    setIssues([]);
    setWarnings([]);
    if (fromLink) setMessage(t("正在读取主题链接…"));
    try {
      const result: ThemeImportResult = fromLink
        ? await fetchThemeFromUrl(text)
        : normalizeTheme(JSON.parse(text));
      applyTheme(result.theme, resolveThemeMode(mode));
      saveTheme(result.theme);
      setHasCustom(true);
      setWarnings(result.ignored);
      setMessage(
        t("已应用：{name}", {
          name: result.theme.name ?? t("未命名主题"),
        }),
      );
    } catch (error) {
      setMessage(null);
      if (error instanceof ThemeValidationError) {
        setIssues(error.issues);
      } else {
        setIssues([t("JSON 解析失败，请检查格式")]);
      }
    } finally {
      setBusy(false);
    }
  }

  function loadCurrent() {
    const theme = loadTheme();
    if (!theme) {
      setMessage(t("还没有保存的主题"));
      return;
    }
    setJson(JSON.stringify(theme, null, 2));
    setIssues([]);
    setMessage(t("保存的主题已载入编辑器"));
  }

  function clearCurrent() {
    if (!window.confirm(t("清除后恢复内置配色，确定继续？"))) return;
    removeTheme();
    clearTheme();
    applyThemeMode(mode);
    setHasCustom(false);
    setIssues([]);
    setMessage(t("已清除自定义主题"));
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    setJson(await file.text());
    setIssues([]);
    setMessage(null);
  }

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm font-medium">{t("内置配色")}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("四套内置配色，各自适配浅色与深色模式。")}
        </p>
        <div
          role="group"
          aria-label={t("内置配色")}
          className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4"
        >
          {PALETTES.map((item) => {
            const active = palette === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => changePalette(item.id)}
                className={`group flex flex-col gap-2 rounded-lg border p-2 text-left transition-colors ${
                  active
                    ? "border-primary bg-accent text-accent-foreground"
                    : "border-border hover:border-foreground/20 hover:bg-accent/60"
                }`}
              >
                <span className="flex h-9 overflow-hidden rounded-md border border-border/60">
                  <span
                    className="relative flex-1"
                    style={{ backgroundColor: item.light[0] }}
                  >
                    <span
                      className="absolute left-1.5 top-1.5 h-1.5 w-5 rounded-full"
                      style={{ backgroundColor: item.light[1] }}
                    />
                  </span>
                  <span
                    className="relative flex-1 border-l border-border/40"
                    style={{ backgroundColor: item.dark[0] }}
                  >
                    <span
                      className="absolute left-1.5 top-1.5 h-1.5 w-5 rounded-full"
                      style={{ backgroundColor: item.dark[1] }}
                    />
                  </span>
                </span>
                <span className="flex items-center gap-1 text-xs font-medium">
                  {active ? <Check className="h-3.5 w-3.5" /> : null}
                  {t(item.label)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <p className="text-sm font-medium">{t("外观")}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {MODES.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={mode === id}
              onClick={() => changeMode(id)}
              className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm ${
                mode === id
                  ? "border-primary bg-accent text-accent-foreground"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t(label)}
            </button>
          ))}
        </div>
      </div>

      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Palette className="h-4 w-4 text-muted-foreground" />
          {t("Ztheme 主题")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            "粘贴 Ztheme 的 Registry JSON、变量 JSON 或主题链接，也可以选择本地文件。应用后会立即生效并保存。",
          )}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {hasCustom ? t("当前使用自定义主题") : t("当前使用内置主题")}
        </p>
      </div>

      <label htmlFor={textareaId} className="block text-sm font-medium">
        {t("主题 JSON")}
      </label>
      <textarea
        id={textareaId}
        value={json}
        onChange={(event) => setJson(event.target.value)}
        rows={12}
        className="w-full rounded-md border border-input bg-background p-3 font-mono text-xs"
        placeholder={'{"cssVars": {"light": {"--primary": "oklch(...)"}}}'}
      />

      <div className="flex flex-wrap items-center gap-3">
        <input
          type="file"
          accept=".json,application/json"
          aria-label={t("选择主题文件")}
          onChange={(event) => void readFile(event.target.files?.[0])}
          className="text-sm"
        />
        <button
          type="button"
          onClick={() => void apply()}
          disabled={busy}
          className="rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
        >
          {t("应用主题")}
        </button>
        <button
          type="button"
          onClick={() => void copyTheme()}
          className="rounded-md border border-border px-4 py-1.5 text-sm"
        >
          {t("复制当前主题")}
        </button>
        <button
          type="button"
          onClick={exportThemeFile}
          className="rounded-md border border-border px-4 py-1.5 text-sm"
        >
          {t("导出主题文件")}
        </button>
        <button
          type="button"
          onClick={() => void pasteTheme()}
          className="rounded-md border border-border px-4 py-1.5 text-sm"
        >
          {t("从剪贴板粘贴")}
        </button>
        <button
          type="button"
          onClick={loadCurrent}
          disabled={!hasCustom}
          className="rounded-md border border-border px-4 py-1.5 text-sm disabled:opacity-50"
        >
          {t("载入当前主题")}
        </button>
        <button
          type="button"
          onClick={clearCurrent}
          disabled={!hasCustom}
          className="rounded-md border border-destructive/40 px-4 py-1.5 text-sm text-destructive disabled:opacity-50"
        >
          {t("清除自定义主题")}
        </button>
      </div>

      {issues.length > 0 && (
        <ul
          role="alert"
          className="list-disc space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-3 pl-6 text-sm text-destructive"
        >
          {issues.map((issue) => (
            <li key={issue}>{localizeThemeIssue(issue, language)}</li>
          ))}
        </ul>
      )}

      {warnings.length > 0 && (
        <p className="text-xs text-muted-foreground" title={warnings.join(", ")}>
          {t("已忽略 {count} 个不支持的变量", { count: warnings.length })}
        </p>
      )}

      {message && <p className="text-sm text-muted-foreground">{message}</p>}
    </div>
  );
}
