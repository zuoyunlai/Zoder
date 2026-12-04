import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { PROVIDERS, providerByShortName } from "../providers";

export interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
}

function capabilityLabel(value: boolean, supported: string): string {
  return value ? supported : "待验证";
}

export function SettingsDialog({ open, onClose }: SettingsDialogProps) {
  const [provider, setProvider] = useState(PROVIDERS[0].shortName);
  const [key, setKey] = useState("");
  const [configured, setConfigured] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [pairingLink, setPairingLink] = useState("");

  const profile = providerByShortName(provider);
  const isConfigured = configured[provider] ?? false;

  useEffect(() => {
    if (!open || !isTauri()) return;
    void invoke<boolean>("has_provider_key", { provider })
      .then((value) =>
        setConfigured((previous) => ({ ...previous, [provider]: value })),
      )
      .catch(() =>
        setConfigured((previous) => ({ ...previous, [provider]: false })),
      );
  }, [open, provider]);

  if (!open) return null;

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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-dialog-title"
        className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xl"
      >
        <h2 id="settings-dialog-title" className="text-lg font-semibold">
          设置
        </h2>

        {isTauri() ? (
          <>
            <label
              htmlFor="provider-select"
              className="mt-4 block text-sm font-medium"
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
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            >
              {PROVIDERS.map((item) => (
                <option key={item.shortName} value={item.shortName}>
                  {item.displayName}
                </option>
              ))}
            </select>

            <p className="mt-2 text-sm text-muted-foreground">
              {profile?.displayName}：
              {isConfigured ? "已配置" : "未配置"}
            </p>

            {profile ? (
              <div className="mt-2 flex flex-wrap gap-2 text-xs text-muted-foreground">
                <span>
                  原生工具：
                  {capabilityLabel(profile.capabilities.nativeTools, "支持")}
                </span>
                <span>
                  并行工具：
                  {capabilityLabel(profile.capabilities.parallelTools, "支持")}
                </span>
                <span>
                  思考内容：
                  {capabilityLabel(profile.capabilities.thinking, "支持")}
                </span>
                <span>
                  严格 JSON：
                  {capabilityLabel(profile.capabilities.strictJson, "支持")}
                </span>
              </div>
            ) : null}
            {profile ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {profile.note}
              </p>
            ) : null}

            <label
              htmlFor="provider-key"
              className="mt-4 block text-sm font-medium"
            >
              API Key
            </label>
            <input
              id="provider-key"
              type="password"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
              placeholder="sk-..."
            />
            {message ? (
              <p className="mt-2 text-sm text-muted-foreground">{message}</p>
            ) : null}

            <button
              type="button"
              onClick={() => {
                void invoke<string>("pairing_link")
                  .then(setPairingLink)
                  .catch((error) =>
                    setMessage(
                      error instanceof Error ? error.message : String(error),
                    ),
                  );
              }}
              className="mt-4 rounded-md border border-border px-3 py-1.5 text-sm"
            >
              获取浏览器配对链接
            </button>
            {pairingLink ? (
              <input
                readOnly
                value={pairingLink}
                aria-label="浏览器配对链接"
                className="mt-2 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
              />
            ) : null}
          </>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">
            浏览器模式无法写入系统凭据，请在桌面端设置 API Key。
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          >
            关闭
          </button>
          {isTauri() ? (
            <button
              type="button"
              onClick={() => void save()}
              className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
            >
              保存
            </button>
          ) : null}
        </div>
      </section>
    </div>
  );
}
