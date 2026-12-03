import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

export interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
}

export function SettingsDialog({ open, onClose }: SettingsDialogProps) {
  const [key, setKey] = useState("");
  const [configured, setConfigured] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pairingLink, setPairingLink] = useState("");

  useEffect(() => {
    if (!open || !isTauri()) return;
    void invoke<boolean>("has_deepseek_key")
      .then(setConfigured)
      .catch(() => setConfigured(false));
  }, [open]);

  if (!open) return null;

  async function save() {
    const value = key.trim();
    if (!value) return;
    try {
      await invoke("set_deepseek_key", { key: value });
      setConfigured(true);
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
            <p className="mt-2 text-sm text-muted-foreground">
              DeepSeek API Key：{configured ? "已配置" : "未配置"}
            </p>
            <label htmlFor="deepseek-key" className="mt-4 block text-sm font-medium">
              API Key
            </label>
            <input
              id="deepseek-key"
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
