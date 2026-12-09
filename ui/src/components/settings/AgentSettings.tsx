import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../../i18n";
import {
  setSlashCommandsEnabled,
  useSlashCommandsEnabled,
} from "../../preferences";
import engineSchema from "../../settings/engine.json";

interface EngineSettingDef {
  key: string;
  field: string;
  type: "int" | "number" | "bool" | "enum" | "url" | "string";
  label: string;
  desc?: string;
  placeholder?: string;
  placeholderByStyle?: Record<string, string>;
  group: "context" | "tools" | "timeouts" | "typesafe";
  role?: "auto-effort" | "tool-pair";
  dependsOn?: string;
  clearWhenDisabled?: boolean;
  format?: "percent";
  values?: string[];
  valueLabels?: Record<string, string>;
  default?: string;
}

const SETTINGS = engineSchema.settings as EngineSettingDef[];
const BY_KEY = new Map(SETTINGS.map((def) => [def.key, def]));

function toPercent(value: string): string {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "";
  return String(Math.round(number * 100));
}

function fromPercent(value: string): string {
  if (!value.trim()) return "";
  const number = Number(value);
  return Number.isFinite(number) ? String(number / 100) : "";
}

function isOn(value: string | undefined): boolean {
  return value === "true" || value === "1";
}

export function AgentSettings() {
  const t = useT();
  const slashCommands = useSlashCommandsEnabled();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [typesafeKey, setTypesafeKey] = useState("");
  const [hasTypesafeKey, setHasTypesafeKey] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      invoke<Record<string, string>>("read_engine_settings"),
      invoke<boolean>("has_typesafe_key").catch(() => false),
    ])
      .then(([settings, hasKey]) => {
        if (cancelled) return;
        const next: Record<string, string> = {};
        for (const def of SETTINGS) {
          const stored = settings?.[def.field] ?? "";
          next[def.field] =
            def.format === "percent" ? toPercent(stored) : stored;
        }
        setValues(next);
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

  function raw(def: EngineSettingDef): string {
    return values[def.field] ?? "";
  }

  function shown(def: EngineSettingDef): string {
    return raw(def) || def.default || "";
  }

  function isEnabled(def: EngineSettingDef): boolean {
    if (!def.dependsOn) return true;
    const dependency = BY_KEY.get(def.dependsOn);
    return dependency ? isOn(raw(dependency)) : true;
  }

  function setValue(field: string, value: string) {
    setValues((previous) => ({ ...previous, [field]: value }));
  }

  function saveValue(def: EngineSettingDef): string {
    if (def.clearWhenDisabled && !isEnabled(def)) return "";
    const value = raw(def);
    switch (def.type) {
      case "bool":
        return isOn(value) ? "true" : "false";
      case "enum":
        return value || def.default || "";
      case "number":
        return def.format === "percent" ? fromPercent(value) : value.trim();
      default:
        return value.trim();
    }
  }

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

  async function saveFields(defs: EngineSettingDef[]) {
    setError(null);
    setMessage(null);
    try {
      await Promise.all(
        defs.map((def) =>
          invoke("save_engine_setting", {
            key: def.key,
            value: saveValue(def),
          }),
        ),
      );
      setMessage(t("已保存，重启应用后生效"));
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : String(saveError),
      );
    }
  }

  async function saveEndpoint() {
    await saveFields(SETTINGS.filter((def) => def.group === "typesafe"));
  }

  async function save() {
    setSaving(true);
    try {
      await saveFields(SETTINGS);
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
        SETTINGS.map((def) =>
          invoke("save_engine_setting", { key: def.key, value: "" }),
        ),
      );
      setValues({});
      setTypesafeKey("");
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

  const autoEffort = SETTINGS.find((def) => def.role === "auto-effort");
  const toolPair = SETTINGS.find((def) => def.role === "tool-pair");
  const contextDefs = SETTINGS.filter(
    (def) => def.group === "context" && !def.role,
  );
  const timeoutDefs = SETTINGS.filter((def) => def.group === "timeouts");
  const typesafeDefs = SETTINGS.filter((def) => def.group === "typesafe");
  const styleDef = typesafeDefs.find((def) => def.type === "enum");
  const style = styleDef ? shown(styleDef) : "";
  const toolDependents = SETTINGS.filter(
    (def) => def.group === "tools" && def.role !== "tool-pair",
  );

  function renderInput(def: EngineSettingDef) {
    if (def.type === "enum") {
      return (
        <select
          value={shown(def)}
          onChange={(event) => setValue(def.field, event.target.value)}
          className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
        >
          {(def.values ?? []).map((value) => (
            <option key={value} value={value}>
              {t(def.valueLabels?.[value] ?? value)}
            </option>
          ))}
        </select>
      );
    }
    const placeholder =
      def.placeholderByStyle?.[style] ?? def.placeholder ?? "";
    return (
      <input
        type={def.type === "url" ? "url" : "text"}
        value={raw(def)}
        onChange={(event) => setValue(def.field, event.target.value)}
        inputMode={
          def.type === "int" || def.type === "number"
            ? "numeric"
            : undefined
        }
        placeholder={placeholder ? t(placeholder) : ""}
        className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm disabled:opacity-50"
      />
    );
  }

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-background/60 p-4">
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

        {autoEffort ? (
          <div className="mt-3 border-t border-border pt-3">
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>{t(autoEffort.label)}</span>
              <input
                type="checkbox"
                checked={isOn(raw(autoEffort))}
                onChange={(event) =>
                  setValue(
                    autoEffort.field,
                    event.target.checked ? "true" : "false",
                  )
                }
                className="h-4 w-4 accent-primary"
              />
            </label>
            {autoEffort.desc ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {t(autoEffort.desc)}
              </p>
            ) : null}
            {isOn(raw(autoEffort)) ? (
              <div className="mt-2 space-y-2">
                {typesafeDefs.map((def) => (
                  <label key={def.key} className="block text-xs">
                    <span>{t(def.label)}</span>
                    {renderInput(def)}
                  </label>
                ))}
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
        ) : null}

        <div className="mt-3 grid gap-3 border-t border-border pt-3 sm:grid-cols-2">
          {contextDefs.map((def) => (
            <label key={def.key} className="block text-sm">
              <span>{t(def.label)}</span>
              {renderInput(def)}
            </label>
          ))}
        </div>

        {toolPair ? (
          <div className="mt-3 border-t border-border pt-3">
            <label className="flex items-center justify-between gap-3 text-sm">
              <span>{t(toolPair.label)}</span>
              <input
                type="checkbox"
                checked={isOn(raw(toolPair))}
                onChange={(event) =>
                  setValue(
                    toolPair.field,
                    event.target.checked ? "true" : "false",
                  )
                }
                className="h-4 w-4 accent-primary"
              />
            </label>
            {toolPair.desc ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {t(toolPair.desc)}
              </p>
            ) : null}
            {toolDependents.map((def) => (
              <label key={def.key} className="mt-2 block text-sm">
                <span>{t(def.label)}</span>
                <input
                  value={raw(def)}
                  onChange={(event) => setValue(def.field, event.target.value)}
                  disabled={!isEnabled(def)}
                  inputMode="numeric"
                  placeholder={def.placeholder ? t(def.placeholder) : ""}
                  className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm disabled:opacity-50"
                />
              </label>
            ))}
          </div>
        ) : null}

        <div className="mt-3 grid gap-3 border-t border-border pt-3 sm:grid-cols-2">
          {timeoutDefs.map((def) => (
            <label key={def.key} className="block text-sm">
              <span>{t(def.label)}</span>
              {renderInput(def)}
            </label>
          ))}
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

      <section className="rounded-lg border border-border bg-background/60 p-4">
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
