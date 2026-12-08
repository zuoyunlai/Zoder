import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getPlatformCapabilities } from "../../platform/policy";
import { Smartphone, Terminal } from "lucide-react";
import { useT } from "../../i18n";
import { useFeature } from "../../features";
import { errorMessage } from "../../errors";
import { logError } from "../../log";
import { createSettingsStore } from "../../settings/schema";

const CONTROL_GROUPS = [
  { id: "sessions", label: "会话" },
  { id: "prompts", label: "提示词" },
  { id: "permissions", label: "审批" },
  { id: "schedules", label: "定时计划" },
] as const;

const CONTROL_GROUP_IDS = CONTROL_GROUPS.map((group) => group.id);

function parseGroups(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter(
    (group): group is string =>
      typeof group === "string" &&
      (CONTROL_GROUP_IDS as readonly string[]).includes(group),
  );
}

export const localControlPrefs = createSettingsStore<{
  readOnly: boolean;
  groups: string[];
}>({
  key: "zoder.localControl",
  version: 2,
  definitions: {
    readOnly: {
      defaultValue: false,
      parse: (value) => (typeof value === "boolean" ? value : undefined),
    },
    groups: {
      defaultValue: [],
      parse: parseGroups,
    },
  },
});

interface PairingClientInfo {
  id: number;
  label: string;
  createdAt: number;
  connections: number;
}

interface LocalControlStatus {
  running: boolean;
  port: number | null;
  readOnly: boolean;
  groups: string[];
}

export function PairingSettings() {
  const t = useT();
  const platform = getPlatformCapabilities();
  const localControlEnabled = useFeature("LocalControl");
  const [pairingLink, setPairingLink] = useState("");
  const [clients, setClients] = useState<PairingClientInfo[]>([]);
  const [copiedLink, setCopiedLink] = useState(false);
  const [readOnlyLink, setReadOnlyLink] = useState(false);
  const [localControlReadOnly, setLocalControlReadOnly] = useState(
    () => localControlPrefs.get().readOnly,
  );
  const [localControlGroups, setLocalControlGroups] = useState(
    () => localControlPrefs.get().groups,
  );
  const [message, setMessage] = useState<string | null>(null);
  const [localControl, setLocalControl] = useState<LocalControlStatus>({
    running: false,
    port: null,
    readOnly: false,
    groups: [],
  });

  useEffect(() => {
    if (!platform.pairing) return;
    void invoke<string | null>("pairing_status")
      .then((link) => setPairingLink(link ?? ""))
      .catch((error) => {
        logError("pairing-status", error);
        setPairingLink("");
      });
  }, []);

  useEffect(() => {
    if (!platform.pairing || !pairingLink) {
      setClients([]);
      return;
    }
    let cancelled = false;
    let reportedFailure = false;
    const load = () => {
      void invoke<PairingClientInfo[]>("pairing_clients")
        .then((list) => {
          if (!cancelled) setClients(list);
        })
        .catch((error) => {
          if (!cancelled && !reportedFailure) {
            reportedFailure = true;
            logError("pairing-clients", error);
          }
        });
    };
    load();
    const timer = setInterval(load, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [pairingLink]);

  useEffect(() => {
    if (!platform.pairing) return;
    void invoke<LocalControlStatus>("local_control_status")
      .then((status) => setLocalControl(status))
      .catch((error) => logError("local-control-status", error));
  }, []);

  function toggleGroup(id: string, checked: boolean) {
    const current =
      localControlGroups.length === 0
        ? [...CONTROL_GROUP_IDS]
        : localControlGroups;
    const next = checked
      ? [...new Set([...current, id])]
      : current.filter((group) => group !== id);
    if (next.length === 0) return;
    const normalized =
      next.length === CONTROL_GROUP_IDS.length
        ? []
        : CONTROL_GROUP_IDS.filter((group) => next.includes(group));
    setLocalControlGroups(normalized);
    localControlPrefs.set({ groups: normalized });
  }

  function isGroupChecked(id: string): boolean {
    const active = localControl.running
      ? localControl.groups
      : localControlGroups;
    return active.length === 0 || active.includes(id);
  }

  async function toggleLocalControl() {
    setMessage(null);
    try {
      const status = await invoke<LocalControlStatus>(
        localControl.running ? "stop_local_control" : "start_local_control",
        localControl.running
          ? undefined
          : { readOnly: localControlReadOnly, groups: localControlGroups },
      );
      setLocalControl(status);
      setMessage(
        status.running
          ? t("本地控制已启动，端口 {port}", {
              port: String(status.port ?? ""),
            })
          : t("本地控制已停止"),
      );
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  async function revoke(client: PairingClientInfo) {
    try {
      await invoke("revoke_pairing_client", { id: client.id });
      setClients((previous) =>
        previous.filter((item) => item.id !== client.id),
      );
      setMessage(t("已断开 {name}", { name: client.label }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  if (!platform.pairing) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("浏览器模式不支持发起局域网配对，请在桌面端操作。")}
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Smartphone className="h-4 w-4 text-muted-foreground" />
          {t("局域网配对")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("启动后生成一条链接，手机或平板在同一局域网打开即可使用当前会话。")}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setMessage(null);
            setReadOnlyLink(false);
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
          {t("开始局域网配对")}
        </button>
        <button
          type="button"
          onClick={() => {
            setMessage(null);
            setReadOnlyLink(true);
            void invoke<string>("start_pairing", { readOnly: true })
              .then((link) => setPairingLink(link))
              .catch((error) =>
                setMessage(
                  error instanceof Error ? error.message : String(error),
                ),
              );
          }}
          className="rounded-md border border-border px-3 py-1.5 text-sm"
        >
          {t("开始只读配对")}
        </button>
        {pairingLink ? (
          <button
            type="button"
            onClick={() => {
              void (async () => {
                setMessage(null);
                try {
                  await invoke("stop_pairing");
                  setPairingLink("");
                  setReadOnlyLink(false);
                  setClients([]);
                  setMessage(t("配对已停止"));
                } catch (error) {
                  setMessage(
                    error instanceof Error ? error.message : String(error),
                  );
                }
              })();
            }}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          >
            {t("停止配对")}
          </button>
        ) : null}
      </div>

      {message ? (
        <p className="text-sm text-muted-foreground">{message}</p>
      ) : null}

      {pairingLink ? (
        <>
          {readOnlyLink ? (
            <p className="text-xs text-amber-600 dark:text-amber-400">
              {t("只读链接：对方可以查看会话，不能发送或审批。")}
            </p>
          ) : null}
          <div className="flex gap-2">
            <input
              readOnly
              value={pairingLink}
              aria-label={t("浏览器配对链接")}
              className="min-w-0 flex-1 rounded-md border border-input bg-background p-2 font-mono text-xs"
            />
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  try {
                    await navigator.clipboard.writeText(pairingLink);
                    setCopiedLink(true);
                    window.setTimeout(() => setCopiedLink(false), 1500);
                  } catch {
                    // Clipboard access can be unavailable in some webviews.
                  }
                })();
              }}
              className="shrink-0 rounded-md border border-border px-3 py-1.5 text-sm"
            >
              {copiedLink ? t("已复制") : t("复制")}
            </button>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("手机与电脑需在同一局域网；首次使用可能需要在 Windows 防火墙中允许 Zoder。拿到链接的人可以操作当前工作区，用完请停止配对。")}
          </p>

          <div>
            <p className="text-sm font-medium">{t("已连接的客户端")}</p>
            {clients.length === 0 ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {t("还没有设备连接；打开配对链接后会出现在这里。")}
              </p>
            ) : (
              <div className="mt-1 space-y-1">
                {clients.map((client) => (
                  <div
                    key={client.id}
                    className="flex items-start justify-between gap-2 rounded-md border border-border p-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium">{client.label}</p>
                      <p className="text-muted-foreground">
                        {t("{count} 个连接", { count: client.connections })} ·{" "}
                        {new Date(client.createdAt * 1000).toLocaleString()}
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label={t("断开 {name}", { name: client.label })}
                      onClick={() => void revoke(client)}
                      className="rounded border border-border px-2 py-0.5 text-muted-foreground hover:text-destructive"
                    >
                      {t("断开")}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      ) : null}

      {localControlEnabled ? (
        <div className="border-t border-border pt-4">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <Terminal className="h-4 w-4 text-muted-foreground" />
            {t("本地控制")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              "开启后，本机脚本可通过 JSON-RPC 驱动会话与审批；仅监听回环地址，默认关闭。",
            )}
          </p>
          <label className="mt-3 flex items-center justify-between gap-3 text-sm">
            <span>{t("只读模式")}</span>
            <input
              type="checkbox"
              checked={
                localControl.running
                  ? localControl.readOnly
                  : localControlReadOnly
              }
              disabled={localControl.running}
              onChange={(event) => {
                const next = event.target.checked;
                setLocalControlReadOnly(next);
                localControlPrefs.set({ readOnly: next });
              }}
              className="h-4 w-4 accent-primary"
            />
          </label>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              "只读模式下只允许查看会话与版本，发送、审批、打开会话和运行计划都会被拒绝。",
            )}
          </p>
          {localControl.running && localControl.readOnly ? (
            <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">
              {t("只读模式已启用")}
            </p>
          ) : null}
          <div className="mt-3 grid gap-1 sm:grid-cols-2">
            {CONTROL_GROUPS.map((group) => (
              <label
                key={group.id}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span>{t(group.label)}</span>
                <input
                  type="checkbox"
                  checked={isGroupChecked(group.id)}
                  disabled={localControl.running}
                  onChange={(event) =>
                    toggleGroup(group.id, event.target.checked)
                  }
                  className="h-4 w-4 accent-primary"
                />
              </label>
            ))}
          </div>
          {!localControl.running ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {t("至少保留一个能力分组。")}
            </p>
          ) : null}
          {localControl.running ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {localControl.groups.length === 0
                ? t("全部能力已启用")
                : t("仅启用：{groups}", {
                    groups: CONTROL_GROUPS.filter((group) =>
                      localControl.groups.includes(group.id),
                    )
                      .map((group) => t(group.label))
                      .join("、"),
                  })}
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void toggleLocalControl()}
              className="rounded-md border border-border px-3 py-1.5 text-sm"
            >
              {localControl.running ? t("停止本地控制") : t("启动本地控制")}
            </button>
            {localControl.running && localControl.port ? (
              <span className="text-xs text-muted-foreground">
                {t("端口 {port}", { port: String(localControl.port) })}
              </span>
            ) : null}
          </div>
          <p className="mt-2 font-mono text-[11px] text-muted-foreground">
            {t("用法：scripts/zoderctl.ps1 session list")}
          </p>
        </div>
      ) : null}
    </div>
  );
}
