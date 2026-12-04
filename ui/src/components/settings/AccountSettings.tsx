import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { KeyRound } from "lucide-react";
import {
  DEGRADATION_LADDER,
  PROVIDERS,
  providerByShortName,
} from "../../providers";

function capabilityLabel(value: boolean, supported: string): string {
  return value ? supported : "待验证";
}

export function AccountSettings() {
  const [provider, setProvider] = useState(PROVIDERS[0].shortName);
  const [key, setKey] = useState("");
  const [configured, setConfigured] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<string | null>(null);

  const profile = providerByShortName(provider);

  useEffect(() => {
    if (!isTauri()) return;
    void Promise.all(
      PROVIDERS.map(async (item) => {
        const value = await invoke<boolean>("has_provider_key", {
          provider: item.shortName,
        }).catch(() => false);
        return [item.shortName, value] as const;
      }),
    ).then((entries) => setConfigured(Object.fromEntries(entries)));
  }, []);

  async function clearProvider(shortName: string) {
    try {
      await invoke("clear_provider_key", { provider: shortName });
      setConfigured((previous) => ({ ...previous, [shortName]: false }));
      setMessage(
        `${providerByShortName(shortName)?.displayName ?? shortName} 的 Key 已清除，重启应用后生效`,
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  async function save() {
    const value = key.trim();
    if (!value) return;
    try {
      await invoke("set_provider_key", { provider, key: value });
      setConfigured((previous) => ({ ...previous, [provider]: true }));
      setKey("");
      setMessage("已保存，重启应用后生效");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  if (!isTauri()) {
    return (
      <p className="text-sm text-muted-foreground">
        浏览器模式无法写入系统凭据，请在桌面端设置 API Key。
      </p>
    );
  }

  return (
    <div className="space-y-6">
      <section>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <KeyRound className="h-4 w-4 text-muted-foreground" />
          模型凭证
        </h3>
        <label
          htmlFor="provider-select"
          className="mt-3 block text-sm font-medium"
        >
          Provider
        </label>
        <select
          id="provider-select"
          value={provider}
          onChange={(event) => {
            setProvider(event.target.value);
            setKey("");
            setMessage(null);
          }}
          className="mt-1 w-full max-w-sm rounded-md border border-input bg-background p-2 text-sm"
        >
          {PROVIDERS.map((item) => (
            <option key={item.shortName} value={item.shortName}>
              {item.displayName}
            </option>
          ))}
        </select>

        {profile ? (
          <>
            <p className="mt-3 text-xs text-muted-foreground">
              {profile.displayName} 的能力画像：原生工具{" "}
              {capabilityLabel(profile.capabilities.nativeTools, "支持")} ·
              并行工具{" "}
              {capabilityLabel(profile.capabilities.parallelTools, "支持")} ·
              思考内容 {capabilityLabel(profile.capabilities.thinking, "支持")}{" "}
              · 严格 JSON{" "}
              {capabilityLabel(profile.capabilities.strictJson, "支持")}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {profile.note}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              可靠性：超时 {profile.reliability.timeoutSeconds}s · 自动重试{" "}
              {profile.reliability.maxRetries} 次 · 退避{" "}
              {profile.reliability.initialRetryMs / 1000}s→
              {profile.reliability.maxRetryMs / 1000}s（429 优先用 Retry-After）
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              降级阶梯：{DEGRADATION_LADDER.join(" → ")}
            </p>
          </>
        ) : null}

        <label
          htmlFor="provider-key"
          className="mt-4 block text-sm font-medium"
        >
          API Key
        </label>
        <div className="mt-1 flex max-w-lg gap-2">
          <input
            id="provider-key"
            type="password"
            value={key}
            onChange={(event) => setKey(event.target.value)}
            className="w-full rounded-md border border-input bg-background p-2 text-sm"
            placeholder="sk-..."
          />
          <button
            type="button"
            onClick={() => void save()}
            className="shrink-0 rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground"
          >
            保存
          </button>
        </div>
        {message ? (
          <p className="mt-2 text-sm text-muted-foreground">{message}</p>
        ) : null}
      </section>

      <section>
        <p className="text-sm font-medium">Provider 状态</p>
        <div className="mt-2 divide-y divide-border rounded-md border border-border">
          {PROVIDERS.map((item) => (
            <div
              key={item.shortName}
              className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
            >
              <span>{item.displayName}</span>
              <span className="flex items-center gap-2 text-xs">
                <span
                  className={
                    configured[item.shortName]
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-muted-foreground"
                  }
                >
                  {configured[item.shortName] ? "已配置" : "未配置"}
                </span>
                {configured[item.shortName] ? (
                  <button
                    type="button"
                    aria-label={`清除 ${item.displayName} 的 Key`}
                    onClick={() => void clearProvider(item.shortName)}
                    className="text-destructive underline"
                  >
                    清除
                  </button>
                ) : null}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
