import { useId, useState } from "react";
import { Palette } from "lucide-react";
import { applyTheme } from "../../theme/apply";
import { saveTheme } from "../../theme/storage";
import { ThemeValidationError, validateTheme } from "../../theme/validate";

export function ThemeSettings() {
  const textareaId = useId();
  const [json, setJson] = useState("");
  const [issues, setIssues] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);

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
    <div className="space-y-4">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Palette className="h-4 w-4 text-muted-foreground" />
          Ztheme 主题
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          粘贴主题 registry JSON，或选择本地文件。应用后会立即生效并保存。
        </p>
      </div>

      <label htmlFor={textareaId} className="block text-sm font-medium">
        主题 JSON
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
          aria-label="选择主题文件"
          onChange={(event) => void readFile(event.target.files?.[0])}
          className="text-sm"
        />
        <button
          type="button"
          onClick={apply}
          className="rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground"
        >
          应用
        </button>
      </div>

      {issues.length > 0 && (
        <ul
          role="alert"
          className="list-disc space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-3 pl-6 text-sm text-destructive"
        >
          {issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}

      {message && <p className="text-sm text-muted-foreground">{message}</p>}
    </div>
  );
}
