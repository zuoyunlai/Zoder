import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../../i18n";
import {
  setSlashCommandsEnabled,
  useSlashCommandsEnabled,
} from "../../preferences";

interface EngineSettings {
  maxTurns: string;
  autoCompactThreshold: string;
  autoCompactTokenLimit: string;
  contextLimit: string;
}

function toPercent(value: string): string {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "";
  return String(Math.round(number * 100));
}

export function AgentSettings() {
  const t = useT();
  const slashCommands = useSlashCommandsEnabled();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [maxTurns, setMaxTurns] = useState("");
  const [threshold, setThreshold] = useState("");
  const [tokenLimit, setTokenLimit] = useState("");
  const [contextLimit, setContextLimit] = useState("");

  useEffect(() => {
    let cancelled = false;
    void invoke<EngineSettings>("read_engine_settings")
      .then((settings) => {
        if (cancelled) return;
        setMaxTurns(settings?.maxTurns ?? "");
        setThreshold(toPercent(settings?.autoCompactThreshold ?? ""));
        setTokenLimit(settings?.autoCompactTokenLimit ?? "");
        setContextLimit(settings?.contextLimit ?? "");
      })
      .catch((loadError) => {
        if (!cancelled) {
          setError(
            loadError instanceof Error ? loadError.message : String(loadError),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function save() {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const percent = threshold.trim()
        ? String(Number(threshold) / 100)
        : "";
      await Promise.all([
        invoke("save_engine_setting", {
          key: "GOOSE_MAX_TURNS",
          value: maxTurns.trim(),
        }),
        invoke("save_engine_setting", {
          key: "GOOSE_AUTO_COMPACT_THRESHOLD",
          value: percent,
        }),
        invoke("save_engine_setting", {
          key: "GOOSE_AUTO_COMPACT_TOKEN_LIMIT",
          value: tokenLimit.trim(),
        }),
        invoke("save_engine_setting", {
          key: "GOOSE_CONTEXT_LIMIT",
          value: contextLimit.trim(),
        }),
      ]);
      setMessage(t("已保存，重启应用后生效"));
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : String(saveError),
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <p className="text-xs text-muted-foreground">{t("加载中…")}</p>;
  }

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border p-4">
        <h3 className="text-sm font-medium">{t("Agent 循环")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("控制智能体的轮次、上下文压缩与命令识别。")}
        </p>
        <label className="mt-3 flex items-center justify-between gap-3 text-sm">
          <span>{t("识别斜杠命令")}</span>
          <input
            type="checkbox"
            checked={slashCommands}
            onChange={(event) =>
              setSlashCommandsEnabled(event.target.checked)
            }
            className="h-4 w-4 accent-primary"
          />
        </label>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span>{t("最大轮次")}</span>
            <input
              value={maxTurns}
              onChange={(event) => setMaxTurns(event.target.value)}
              inputMode="numeric"
              placeholder="1000"
              className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span>{t("上下文窗口上限（Token）")}</span>
            <input
              value={contextLimit}
              onChange={(event) => setContextLimit(event.target.value)}
              inputMode="numeric"
              placeholder={t("自动")}
              className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span>{t("上下文压缩阈值 %")}</span>
            <input
              value={threshold}
              onChange={(event) => setThreshold(event.target.value)}
              inputMode="numeric"
              placeholder="80"
              className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span>{t("压缩词元上限")}</span>
            <input
              value={tokenLimit}
              onChange={(event) => setTokenLimit(event.target.value)}
              inputMode="numeric"
              placeholder="225000"
              className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            />
          </label>
        </div>
        <div className="mt-3 flex justify-end">
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            {saving ? t("保存中…") : t("保存")}
          </button>
        </div>
        {message ? (
          <p className="mt-2 text-xs text-muted-foreground">{message}</p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </section>
      <p className="text-xs text-muted-foreground">
        {t("语音、提示注入检测与外部后端等选项当前内置后端暂不支持。")}
      </p>
    </div>
  );
}
