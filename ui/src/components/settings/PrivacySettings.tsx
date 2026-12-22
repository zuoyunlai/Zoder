import { useEffect, useState } from "react";
import { errorText as errorMessage } from "../../errors";
import { invoke } from "@tauri-apps/api/core";
import { getPlatformCapabilities } from "../../platform/policy";
import { Lock } from "lucide-react";
import { useT } from "../../i18n";
import {
  parsePatterns,
  patternsToText,
  type RedactionInfo,
} from "../../privacy";

export function PrivacySettings() {
  const t = useT();
  const [rules, setRules] = useState("");
  const [builtin, setBuiltin] = useState<string[]>([]);
  const [path, setPath] = useState("");
  const [testText, setTestText] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!getPlatformCapabilities().desktop) return;
    void invoke<RedactionInfo>("get_redaction_rules")
      .then((info) => {
        setRules(patternsToText(info.patterns));
        setBuiltin(info.builtin);
        setPath(info.path);
      })
      .catch((loadError) => setError(errorMessage(loadError)));
  }, []);

  async function runPreview() {
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      setPreview(
        await invoke<string>("preview_redaction", {
          text: testText,
          patterns: parsePatterns(rules),
        }),
      );
    } catch (previewError) {
      setError(errorMessage(previewError));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const info = await invoke<RedactionInfo>("save_redaction_rules", {
        patterns: parsePatterns(rules),
      });
      setRules(patternsToText(info.patterns));
      setBuiltin(info.builtin);
      setPath(info.path);
      setMessage(t("已保存；重启后端后生效"));
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setBusy(false);
    }
  }

  async function restart() {
    if (!window.confirm(t("重启后端会中断正在运行的会话，确定继续？"))) {
      return;
    }
    setError(null);
    try {
      await invoke("restart_backend");
      setMessage(t("后端正在重启"));
    } catch (restartError) {
      setError(errorMessage(restartError));
    }
  }

  if (!getPlatformCapabilities().desktop) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("浏览器模式无法编辑脱敏规则，请在桌面端操作。")}
      </p>
    );
  }

  return (
    <div className="space-y-4 text-sm">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Lock className="h-4 w-4 text-muted-foreground" />
          {t("隐私与脱敏")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("工具输出、日志、通知与导出会先经过内置规则；这里可以追加自定义正则。")}
        </p>
        {path ? (
          <p className="mt-1 font-mono text-[11px] text-muted-foreground">
            {t("规则文件")}：{path}
          </p>
        ) : null}
      </div>

      <details className="rounded-md border border-border bg-background/60 p-3 text-xs">
        <summary className="cursor-pointer font-medium">
          {t("内置规则")}（{builtin.length}）
        </summary>
        <ul className="mt-2 space-y-1">
          {builtin.map((pattern) => (
            <li key={pattern} className="font-mono text-[11px] break-all">
              {pattern}
            </li>
          ))}
        </ul>
      </details>

      <label className="block">
        <span className="font-medium">{t("自定义脱敏规则")}</span>
        <textarea
          aria-label={t("自定义脱敏规则")}
          value={rules}
          onChange={(event) => setRules(event.target.value)}
          rows={5}
          placeholder={"secret-[0-9]+\ninternal-[A-Z]+"}
          className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
        />
        <span className="mt-1 block text-xs text-muted-foreground">
          {t("一行一条正则；保存后重启后端生效。")}
        </span>
      </label>

      <label className="block">
        <span className="font-medium">{t("测试文本")}</span>
        <textarea
          aria-label={t("测试文本")}
          value={testText}
          onChange={(event) => setTestText(event.target.value)}
          rows={3}
          className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
        />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void runPreview()}
          disabled={busy}
          className="rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
        >
          {t("测试脱敏")}
        </button>
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy}
          className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
        >
          {t("保存规则")}
        </button>
        <button
          type="button"
          onClick={() => void restart()}
          className="rounded-md border border-border px-3 py-1.5 text-sm"
        >
          {t("重启后端以生效")}
        </button>
      </div>

      {preview !== null ? (
        <div>
          <p className="text-xs font-medium">{t("预览结果")}</p>
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded border border-border bg-background/60 p-2 font-mono text-xs">
            {preview}
          </pre>
        </div>
      ) : null}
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
