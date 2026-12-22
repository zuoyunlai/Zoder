import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getPlatformCapabilities } from "../../platform/policy";
import { AlertTriangle, Check, Copy } from "lucide-react";
import { useT } from "../../i18n";

interface PromptFile {
  name: string;
  description: string;
  content: string;
  customized: boolean;
}

export function PromptSettings() {
  const t = useT();
  const [prompts, setPrompts] = useState<PromptFile[]>([]);
  const [selected, setSelected] = useState<PromptFile | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [onlyCustomized, setOnlyCustomized] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState<string | null>(null);

  async function load() {
    try {
      const list = await invoke<PromptFile[]>("list_prompts");
      setPrompts(Array.isArray(list) ? list : []);
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : String(loadError),
      );
    }
  }

  useEffect(() => {
    if (getPlatformCapabilities().desktop) void load();
  }, []);

  function startEdit(prompt: PromptFile) {
    setSelected(prompt);
    setDraft(prompt.content);
    setMessage(null);
    setError(null);
  }

  async function copyPrompt(prompt: PromptFile) {
    try {
      await navigator.clipboard.writeText(prompt.content);
      setCopiedPrompt(prompt.name);
      window.setTimeout(() => setCopiedPrompt(null), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  async function save() {
    if (!selected) return;
    if (!draft.trim()) {
      setError(t("自定义提示词不能为空"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await invoke("save_prompt", {
        name: selected.name,
        content: draft,
      });
      setMessage(t("已保存，重启应用后生效"));
      setSelected(null);
      await load();
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : String(saveError),
      );
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    if (!selected) return;
    setSaving(true);
    setError(null);
    try {
      await invoke("reset_prompt", { name: selected.name });
      setMessage(t("已恢复内置提示词，重启应用后生效"));
      setSelected(null);
      await load();
    } catch (resetError) {
      setError(
        resetError instanceof Error ? resetError.message : String(resetError),
      );
    } finally {
      setSaving(false);
    }
  }

  async function resetAll() {
    const customized = prompts.filter((prompt) => prompt.customized);
    if (customized.length === 0) return;
    if (!window.confirm(`${t("恢复默认")}?`)) return;
    setSaving(true);
    setError(null);
    try {
      await Promise.all(
        customized.map((prompt) =>
          invoke("reset_prompt", { name: prompt.name }),
        ),
      );
      setMessage(t("已恢复内置提示词，重启应用后生效"));
      setSelected(null);
      await load();
    } catch (resetError) {
      setError(
        resetError instanceof Error ? resetError.message : String(resetError),
      );
    } finally {
      setSaving(false);
    }
  }

  if (!getPlatformCapabilities().desktop) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("浏览器模式无法编辑提示词，请在桌面端操作。")}
      </p>
    );
  }

  const filtered = prompts.filter((prompt) => {
    if (onlyCustomized && !prompt.customized) return false;
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return `${prompt.name} ${prompt.description}`
      .toLowerCase()
      .includes(needle);
  });

  return (
    <div className="space-y-4">
      <div className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <p>
          {t(
            "自定义提示词用于覆盖内置模板（Jinja2 语法）。修改模板变量时请小心，错误的更改可能导致功能失效。",
          )}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label={t("搜索提示词")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("搜索名称或描述")}
          className="min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-1.5 text-xs"
        />
        <button
          type="button"
          aria-pressed={onlyCustomized}
          onClick={() => setOnlyCustomized((previous) => !previous)}
          className={`rounded-md border px-3 py-1.5 text-xs ${
            onlyCustomized
              ? "border-primary/50 bg-primary/10 text-foreground"
              : "border-border text-muted-foreground"
          }`}
        >
          {t("只看已自定义")}
        </button>
        <span className="text-xs text-muted-foreground">
          {t("{count} 个模板", { count: filtered.length })}
        </span>
        {prompts.some((prompt) => prompt.customized) ? (
          <button
            type="button"
            onClick={() => void resetAll()}
            disabled={saving}
            className="rounded-md border border-border px-2 py-1 text-xs disabled:opacity-50"
          >
            {t("恢复默认")}
          </button>
        ) : null}
      </div>
      <div className="space-y-2">
        {filtered.map((prompt) => (
          <div
            key={prompt.name}
            className="rounded-lg border border-border bg-background/60 p-3"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-sm">
                  <span className="truncate font-medium">{prompt.name}</span>
                  {prompt.customized ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t("已自定义")}
                    </span>
                  ) : null}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {prompt.description}
                </p>
              </div>
              <span className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  aria-label={
                    copiedPrompt === prompt.name ? t("已复制") : t("复制")
                  }
                  title={copiedPrompt === prompt.name ? t("已复制") : t("复制")}
                  onClick={() => void copyPrompt(prompt)}
                  className="rounded-md border border-border p-1"
                >
                  {copiedPrompt === prompt.name ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => startEdit(prompt)}
                  className="rounded-md border border-border px-3 py-1 text-xs"
                >
                  {t("编辑")}
                </button>
              </span>
            </div>
            {selected?.name === prompt.name ? (
              <div className="mt-3 space-y-2 border-t border-border pt-3">
                <textarea
                  aria-label={t("提示词内容")}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  rows={10}
                  placeholder={t(
                    "当前使用内置提示词。输入自定义内容并保存后将覆盖内置模板。",
                  )}
                  className="w-full resize-y rounded-md border border-input bg-background p-2 font-mono text-xs"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setSelected(null)}
                    disabled={saving}
                    className="rounded-md border border-border px-3 py-1 text-xs"
                  >
                    {t("取消")}
                  </button>
                  <button
                    type="button"
                    onClick={() => void reset()}
                    disabled={saving || !prompt.customized}
                    className="rounded-md border border-border px-3 py-1 text-xs disabled:opacity-50"
                  >
                    {t("恢复默认")}
                  </button>
                  <button
                    type="button"
                    onClick={() => void save()}
                    disabled={saving}
                    className="rounded-md bg-primary px-3 py-1 text-xs text-primary-foreground disabled:opacity-50"
                  >
                    {saving ? t("保存中…") : t("保存")}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ))}
        {filtered.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            {t("没有匹配的提示词")}
          </p>
        ) : null}
      </div>
      {message ? (
        <p className="text-xs text-muted-foreground">{message}</p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
