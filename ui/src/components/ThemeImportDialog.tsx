import { useId, useState } from "react";
import { applyTheme } from "../theme/apply";
import { saveTheme } from "../theme/storage";
import { ThemeValidationError, validateTheme } from "../theme/validate";

export interface ThemeImportDialogProps {
  open: boolean;
  onClose: () => void;
  onApplied?: (name?: string) => void;
}

export function ThemeImportDialog({
  open,
  onClose,
  onApplied,
}: ThemeImportDialogProps) {
  const textareaId = useId();
  const [json, setJson] = useState("");
  const [issues, setIssues] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  if (!open) return null;

  function apply() {
    try {
      const theme = validateTheme(JSON.parse(json));
      const mode = document.documentElement.classList.contains("dark")
        ? "dark"
        : "light";
      applyTheme(theme, mode);
      saveTheme(theme);
      setIssues([]);
      setMessage(`已应用：${theme.name ?? "未命名主题"}`);
      onApplied?.(theme.name);
    } catch (error) {
      setMessage(null);
      if (error instanceof ThemeValidationError) {
        setIssues(error.issues);
      } else {
        setIssues(["JSON 解析失败，请检查格式"]);
      }
    }
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    setJson(await file.text());
    setIssues([]);
    setMessage(null);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="theme-dialog-title"
        className="w-full max-w-xl rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xl"
      >
        <h2 id="theme-dialog-title" className="text-lg font-semibold">
          导入 Ztheme 主题
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          粘贴主题 registry JSON，或选择本地文件。
        </p>

        <label htmlFor={textareaId} className="mt-4 block text-sm font-medium">
          主题 JSON
        </label>
        <textarea
          id={textareaId}
          value={json}
          onChange={(event) => setJson(event.target.value)}
          rows={10}
          className="mt-1 w-full rounded-md border border-input bg-background p-3 font-mono text-xs"
          placeholder={'{"cssVars": {"light": {"--primary": "oklch(...)"}}}'}
        />

        <input
          type="file"
          accept=".json,application/json"
          aria-label="选择主题文件"
          onChange={(event) => void readFile(event.target.files?.[0])}
          className="mt-3 block text-sm"
        />

        {issues.length > 0 && (
          <ul
            role="alert"
            className="mt-3 list-disc space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-3 pl-6 text-sm text-destructive"
          >
            {issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        )}

        {message && (
          <p className="mt-3 text-sm text-muted-foreground">{message}</p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          >
            关闭
          </button>
          <button
            type="button"
            onClick={apply}
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
          >
            应用
          </button>
        </div>
      </section>
    </div>
  );
}
