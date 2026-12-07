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
  autoEffortEnabled: string;
  toolPairSummarization: string;
  toolCallCutoff: string;
  retryTimeout: string;
  failureTimeout: string;
  stopHookBlockCap: string;
  typesafeBaseUrl: string;
  typesafeModel: string;
  typesafeApiStyle: string;
}

function toPercent(value: string): string {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "";
  return String(Math.round(number * 100));
}

function isOn(value: string): boolean {
  return value === "true" || value === "1";
}

const SETTING_KEYS = [
  "GOOSE_MAX_TURNS",
  "GOOSE_AUTO_COMPACT_THRESHOLD",
  "GOOSE_AUTO_COMPACT_TOKEN_LIMIT",
  "GOOSE_CONTEXT_LIMIT",
  "GOOSE_AUTO_EFFORT_ENABLED",
  "GOOSE_TOOL_PAIR_SUMMARIZATION",
  "GOOSE_TOOL_CALL_CUTOFF",
  "GOOSE_RECIPE_RETRY_TIMEOUT_SECONDS",
  "GOOSE_RECIPE_ON_FAILURE_TIMEOUT_SECONDS",
  "GOOSE_STOP_HOOK_BLOCK_CAP",
  "TYPESAFE_BASE_URL",
  "TYPESAFE_MODEL",
  "TYPESAFE_API_STYLE",
] as const;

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
  const [autoEffort, setAutoEffort] = useState(false);
  const [typesafeKey, setTypesafeKey] = useState("");
  const [hasTypesafeKey, setHasTypesafeKey] = useState(false);
  const [toolPair, setToolPair] = useState(false);
  const [toolCutoff, setToolCutoff] = useState("");
  const [retryTimeout, setRetryTimeout] = useState("");
  const [failureTimeout, setFailureTimeout] = useState("");
  const [stopCap, setStopCap] = useState("");
  const [typesafeBaseUrl, setTypesafeBaseUrl] = useState("");
  const [typesafeModel, setTypesafeModel] = useState("");
  const [typesafeApiStyle, setTypesafeApiStyle] = useState("typesafe");

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      invoke<EngineSettings>("read_engine_settings"),
      invoke<boolean>("has_typesafe_key").catch(() => false),
    ])
      .then(([settings, hasKey]) => {
        if (cancelled) return;
        setMaxTurns(settings?.maxTurns ?? "");
        setThreshold(toPercent(settings?.autoCompactThreshold ?? ""));
        setTokenLimit(settings?.autoCompactTokenLimit ?? "");
        setContextLimit(settings?.contextLimit ?? "");
        setAutoEffort(isOn(settings?.autoEffortEnabled ?? ""));
        setToolPair(isOn(settings?.toolPairSummarization ?? ""));
        setToolCutoff(settings?.toolCallCutoff ?? "");
        setRetryTimeout(settings?.retryTimeout ?? "");
        setFailureTimeout(settings?.failureTimeout ?? "");
        setStopCap(settings?.stopHookBlockCap ?? "");
        setTypesafeBaseUrl(settings?.typesafeBaseUrl ?? "");
        setTypesafeModel(settings?.typesafeModel ?? "");
        setTypesafeApiStyle(
          settings?.typesafeApiStyle === "openai" ? "openai" : "typesafe",
        );
        setHasTypesafeKey(Boolean(hasKey));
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

  async function saveKey() {
    setError(null);
    setMessage(null);
    try {
      await invoke("set_typesafe_key", { key: typesafeKey });
      setHasTypesafeKey(typesafeKey.trim().length > 0);
      setTypesafeKey("");
      setMessage(t("已保存，重启应用后生效"));
    } catch (keyError) {
      setError(
        keyError instanceof Error ? keyError.message : String(keyError),
      );
    }
  }

  async function clearKey() {
    setError(null);
    setMessage(null);
    try {
      await invoke("set_typesafe_key", { key: "" });
      setHasTypesafeKey(false);
      setTypesafeKey("");
    } catch (keyError) {
      setError(
        keyError instanceof Error ? keyError.message : String(keyError),
      );
    }
  }

  async function saveEndpoint() {
    setError(null);
    setMessage(null);
    try {
      await Promise.all([
        invoke("save_engine_setting", {
          key: "TYPESAFE_BASE_URL",
          value: typesafeBaseUrl.trim(),
        }),
        invoke("save_engine_setting", {
          key: "TYPESAFE_MODEL",
          value: typesafeModel.trim(),
        }),
        invoke("save_engine_setting", {
          key: "TYPESAFE_API_STYLE",
          value: typesafeApiStyle,
        }),
      ]);
      setMessage(t("已保存，重启应用后生效"));
    } catch (endpointError) {
      setError(
        endpointError instanceof Error
          ? endpointError.message
          : String(endpointError),
      );
    }
  }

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
        invoke("save_engine_setting", {
          key: "GOOSE_AUTO_EFFORT_ENABLED",
          value: autoEffort ? "true" : "false",
        }),
        invoke("save_engine_setting", {
          key: "GOOSE_TOOL_PAIR_SUMMARIZATION",
          value: toolPair ? "true" : "false",
        }),
        invoke("save_engine_setting", {
          key: "GOOSE_TOOL_CALL_CUTOFF",
          value: toolPair ? toolCutoff.trim() : "",
        }),
        invoke("save_engine_setting", {
          key: "GOOSE_RECIPE_RETRY_TIMEOUT_SECONDS",
          value: retryTimeout.trim(),
        }),
        invoke("save_engine_setting", {
          key: "GOOSE_RECIPE_ON_FAILURE_TIMEOUT_SECONDS",
          value: failureTimeout.trim(),
        }),
        invoke("save_engine_setting", {
          key: "GOOSE_STOP_HOOK_BLOCK_CAP",
          value: stopCap.trim(),
        }),
        invoke("save_engine_setting", {
          key: "TYPESAFE_BASE_URL",
          value: typesafeBaseUrl.trim(),
        }),
        invoke("save_engine_setting", {
          key: "TYPESAFE_MODEL",
          value: typesafeModel.trim(),
        }),
        invoke("save_engine_setting", {
          key: "TYPESAFE_API_STYLE",
          value: typesafeApiStyle,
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

  async function resetDefaults() {
    if (!window.confirm(t("恢复 Agent 设置为默认值？"))) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await Promise.all(
        SETTING_KEYS.map((key) =>
          invoke("save_engine_setting", { key, value: "" }),
        ),
      );
      setMaxTurns("");
      setThreshold("");
      setTokenLimit("");
      setContextLimit("");
      setAutoEffort(false);
      setToolPair(false);
      setToolCutoff("");
      setRetryTimeout("");
      setFailureTimeout("");
      setStopCap("");
      setTypesafeBaseUrl("");
      setTypesafeModel("");
      setTypesafeApiStyle("typesafe");
      setMessage(t("已恢复默认设置，重启应用后生效"));
    } catch (resetError) {
      setError(
        resetError instanceof Error ? resetError.message : String(resetError),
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

        <div className="mt-3 border-t border-border pt-3">
          <label className="flex items-center justify-between gap-3 text-sm">
            <span>{t("自动思考强度")}</span>
            <input
              type="checkbox"
              checked={autoEffort}
              onChange={(event) => setAutoEffort(event.target.checked)}
              className="h-4 w-4 accent-primary"
            />
          </label>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("为每个请求自动选择思考强度，需要 TypeSafe API 密钥。")}
          </p>
          {autoEffort ? (
            <div className="mt-2 space-y-2">
              <label className="block text-xs">
                <span>{t("接口类型")}</span>
                <select
                  value={typesafeApiStyle}
                  onChange={(event) =>
                    setTypesafeApiStyle(event.target.value)
                  }
                  className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                >
                  <option value="typesafe">TypeSafe</option>
                  <option value="openai">{t("OpenAI 兼容")}</option>
                </select>
              </label>
              <label className="block text-xs">
                <span>{t("Base URL")}</span>
                <input
                  type="url"
                  value={typesafeBaseUrl}
                  onChange={(event) => setTypesafeBaseUrl(event.target.value)}
                  placeholder={
                    typesafeApiStyle === "openai"
                      ? "https://maas-api.antdigital.com/v1/chat/completions"
                      : "https://api.typesafe.ai"
                  }
                  className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                />
              </label>
              <label className="block text-xs">
                <span>{t("决策模型")}</span>
                <input
                  type="text"
                  value={typesafeModel}
                  onChange={(event) => setTypesafeModel(event.target.value)}
                  placeholder={
                    typesafeApiStyle === "openai" ? t("中转提供的模型名") : "jev-latest"
                  }
                  className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                />
              </label>
              <p className="text-[11px] text-muted-foreground">
                {t(
                  "OpenAI 兼容模式会请求 /v1/chat/completions，适用于国内中转。",
                )}
              </p>
              <button
                type="button"
                onClick={() => void saveEndpoint()}
                className="rounded-md border border-border px-3 py-1 text-xs"
              >
                {t("保存端点")}
              </button>
              <label className="block text-xs">
                <span>{t("TypeSafe API 密钥")}</span>
                <input
                  type="password"
                  value={typesafeKey}
                  onChange={(event) => setTypesafeKey(event.target.value)}
                  placeholder={
                    hasTypesafeKey
                      ? t("已保存，输入新值可替换")
                      : t("输入 API 密钥")
                  }
                  className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                />
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void saveKey()}
                  className="rounded-md border border-border px-3 py-1 text-xs"
                >
                  {t("保存密钥")}
                </button>
                {hasTypesafeKey ? (
                  <button
                    type="button"
                    onClick={() => void clearKey()}
                    className="rounded-md border border-border px-3 py-1 text-xs"
                  >
                    {t("清除密钥")}
                  </button>
                ) : null}
                {hasTypesafeKey ? (
                  <span className="text-[11px] text-muted-foreground">
                    {t("已保存密钥")}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        <div className="mt-3 grid gap-3 border-t border-border pt-3 sm:grid-cols-2">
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

        <div className="mt-3 border-t border-border pt-3">
          <label className="flex items-center justify-between gap-3 text-sm">
            <span>{t("工具对压缩")}</span>
            <input
              type="checkbox"
              checked={toolPair}
              onChange={(event) => setToolPair(event.target.checked)}
              className="h-4 w-4 accent-primary"
            />
          </label>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("汇总较早的工具请求和响应以节省上下文。")}
          </p>
          <label className="mt-2 block text-sm">
            <span>{t("截断值")}</span>
            <input
              value={toolCutoff}
              onChange={(event) => setToolCutoff(event.target.value)}
              disabled={!toolPair}
              inputMode="numeric"
              placeholder={t("自动")}
              className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm disabled:opacity-50"
            />
          </label>
        </div>

        <div className="mt-3 grid gap-3 border-t border-border pt-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span>{t("重试超时")}</span>
            <input
              value={retryTimeout}
              onChange={(event) => setRetryTimeout(event.target.value)}
              inputMode="numeric"
              placeholder="300"
              className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span>{t("失败超时")}</span>
            <input
              value={failureTimeout}
              onChange={(event) => setFailureTimeout(event.target.value)}
              inputMode="numeric"
              placeholder="600"
              className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span>{t("停止钩子阻止上限")}</span>
            <input
              value={stopCap}
              onChange={(event) => setStopCap(event.target.value)}
              inputMode="numeric"
              placeholder="8"
              className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            />
          </label>
        </div>

        <div className="mt-3 flex justify-end">
          <button
            type="button"
            onClick={() => void resetDefaults()}
            disabled={saving}
            className="rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
          >
            {t("恢复默认设置")}
          </button>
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

      <section className="rounded-lg border border-border p-4">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          {t("外部后端（ACP）")}
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {t("暂不支持")}
          </span>
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("默认启动本地内置后端；连接外部 ACP 后端的能力尚未提供。")}
        </p>
        <label className="mt-3 flex items-center justify-between gap-3 text-sm opacity-60">
          <span>{t("使用外部后端")}</span>
          <input type="checkbox" disabled className="h-4 w-4" />
        </label>
      </section>
    </div>
  );
}
