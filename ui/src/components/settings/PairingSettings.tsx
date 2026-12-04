import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Smartphone } from "lucide-react";

export function PairingSettings() {
  const [pairingLink, setPairingLink] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    void invoke<string | null>("pairing_status")
      .then((link) => setPairingLink(link ?? ""))
      .catch(() => setPairingLink(""));
  }, []);

  if (!isTauri()) {
    return (
      <p className="text-sm text-muted-foreground">
        浏览器模式不支持发起局域网配对，请在桌面端操作。
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Smartphone className="h-4 w-4 text-muted-foreground" />
          局域网配对
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          启动后生成一条链接，手机或平板在同一局域网打开即可使用当前会话。
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setMessage(null);
            void invoke<string>("start_pairing")
              .then((link) => setPairingLink(link))
              .catch((error) =>
                setMessage(
                  error instanceof Error ? error.message : String(error),
                ),
              );
          }}
          className="rounded-md border border-border px-3 py-1.5 text-sm"
        >
          开始局域网配对
        </button>
        {pairingLink ? (
          <button
            type="button"
            onClick={() => {
              void invoke("stop_pairing");
              setPairingLink("");
              setMessage("配对已停止");
            }}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          >
            停止配对
          </button>
        ) : null}
      </div>

      {message ? (
        <p className="text-sm text-muted-foreground">{message}</p>
      ) : null}

      {pairingLink ? (
        <>
          <input
            readOnly
            value={pairingLink}
            aria-label="浏览器配对链接"
            className="w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
          />
          <p className="text-xs text-muted-foreground">
            手机与电脑需在同一局域网；首次使用可能需要在 Windows
            防火墙中允许 RustCode。拿到链接的人可以操作当前工作区，用完请停止配对。
          </p>
        </>
      ) : null}
    </div>
  );
}
