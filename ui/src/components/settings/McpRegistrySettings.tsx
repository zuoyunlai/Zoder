import { useCallback, useEffect, useState } from "react";
import { useT } from "../../i18n";
import { logError } from "../../log";
import { errorText as errorMessage } from "../../errors";
import {
  clearMcpGrant,
  deleteMcpRegistryEntry,
  listBackends,
  listMcpGrants,
  listMcpRegistry,
  saveMcpRegistryEntry,
  setMcpGrant,
} from "../../backendAdmin";
import type { BackendProfile } from "../../backendProfiles";
import type {
  McpGrantsFile,
  McpRegistryEntry,
  McpRegistryFile,
} from "../../mcp";

const HOST = "local";

function statusLabel(status: McpRegistryEntry["status"], t: (text: string) => string): string {
  switch (status) {
    case "needs-sign-in":
      return t("需登录");
    case "command-not-found":
      return t("命令未找到");
    case "unreachable":
      return t("无法连接");
    case "startup-error":
      return t("启动错误");
    default:
      return t("正常");
  }
}

/**
 * Shared MCP registry panel (P2 T027): one list per host, per-backend grants,
 * sparse workspace overrides and status diagnostics. Values never appear here;
 * only names/URLs/commands are shown.
 */
export function McpRegistrySettings() {
  const t = useT();
  const [registry, setRegistry] = useState<McpRegistryFile | null>(null);
  const [grants, setGrants] = useState<McpGrantsFile | null>(null);
  const [profiles, setProfiles] = useState<BackendProfile[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [workspaceInputs, setWorkspaceInputs] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const [nextRegistry, nextGrants, list] = await Promise.all([
        listMcpRegistry(),
        listMcpGrants(),
        listBackends(),
      ]);
      setRegistry(nextRegistry);
      setGrants(nextGrants);
      setProfiles(list.profiles);
      setError(null);
    } catch (loadError) {
      logError("mcp-registry-load", loadError);
      setError(errorMessage(loadError));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError(null);
    try {
      await action();
      await load();
    } catch (actionError) {
      logError("mcp-registry-action", actionError);
      setError(errorMessage(actionError));
    } finally {
      setBusy(null);
    }
  }

  function hasGrant(entry: McpRegistryEntry, backendId: string): boolean {
    return Boolean(
      grants?.grants.some(
        (grant) =>
          grant.state === "on" &&
          grant.hostId === entry.hostId &&
          grant.backendId === backendId &&
          grant.serverId === entry.serverId &&
          !grant.workspaceId,
      ),
    );
  }

  function toggleGrant(entry: McpRegistryEntry, backendId: string) {
    const key = `${entry.serverId}:${backendId}`;
    void run(key, async () => {
      if (hasGrant(entry, backendId)) {
        await clearMcpGrant({
          hostId: entry.hostId,
          backendId,
          serverId: entry.serverId,
        });
      } else {
        await setMcpGrant({
          hostId: entry.hostId,
          backendId,
          serverId: entry.serverId,
        });
      }
    });
  }

  function addWorkspaceOverride(entry: McpRegistryEntry, enabled: boolean) {
    const workspaceId = (workspaceInputs[entry.serverId] ?? "").trim();
    if (!workspaceId) return;
    void run(`${entry.serverId}:ws`, async () => {
      await saveMcpRegistryEntry({
        ...entry,
        workspaceOverrides: [
          ...entry.workspaceOverrides.filter(
            (item) => item.workspaceId !== workspaceId,
          ),
          { workspaceId, enabled },
        ],
      });
      setWorkspaceInputs((current) => ({ ...current, [entry.serverId]: "" }));
    });
  }

  function removeWorkspaceOverride(entry: McpRegistryEntry, workspaceId: string) {
    void run(`${entry.serverId}:ws`, async () => {
      await saveMcpRegistryEntry({
        ...entry,
        workspaceOverrides: entry.workspaceOverrides.filter(
          (item) => item.workspaceId !== workspaceId,
        ),
      });
    });
  }

  const backends = [
    { id: "bundled", name: t("内置 goose") },
    ...profiles.map((profile) => ({ id: profile.id, name: profile.name })),
  ];

  return (
    <section className="space-y-3 rounded-md border border-border bg-background/60 p-3">
      <div>
        <h3 className="text-sm font-medium">{t("MCP 注册与后端授权")}</h3>
        <p className="text-[11px] text-muted-foreground">
          {t("按 host 集中管理；秘密只保存名称并由系统凭据库持有，未授予的后端不会收到条目。")}
        </p>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {!registry || !grants ? (
        <p className="text-xs text-muted-foreground">{t("正在加载…")}</p>
      ) : registry.entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("还没有注册的 MCP 服务器。")}</p>
      ) : (
        <ul className="space-y-2">
          {registry.entries
            .filter((entry) => entry.hostId === HOST)
            .map((entry) => (
              <li key={entry.serverId} className="rounded border border-border p-2 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-medium">
                      {entry.name}
                      <span className="ml-2 rounded border border-border px-1 text-[10px] font-normal text-muted-foreground">
                        {entry.transport}
                      </span>
                      <span className="ml-1 rounded border border-border px-1 text-[10px] font-normal text-muted-foreground">
                        {statusLabel(entry.status, t)}
                      </span>
                    </p>
                    <p className="truncate font-mono text-[11px] text-muted-foreground">
                      {entry.transport === "http" ? entry.url : `${entry.command} ${entry.args.join(" ")}`}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(`${entry.serverId}:delete`, async () => {
                        await deleteMcpRegistryEntry(entry.hostId, entry.serverId);
                      })
                    }
                    className="shrink-0 rounded border border-border px-2 py-0.5 text-[11px] disabled:opacity-50"
                  >
                    {t("删除")}
                  </button>
                </div>

                <div className="mt-2 flex flex-wrap gap-2">
                  {backends.map((backend) => (
                    <label key={backend.id} className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        disabled={busy !== null}
                        checked={hasGrant(entry, backend.id)}
                        onChange={() => toggleGrant(entry, backend.id)}
                      />
                      <span>{backend.name}</span>
                    </label>
                  ))}
                </div>

                <div className="mt-2 space-y-1">
                  {entry.workspaceOverrides.map((override) => (
                    <div key={override.workspaceId} className="flex items-center gap-2 text-[11px]">
                      <span className="truncate font-mono">{override.workspaceId}</span>
                      <span className="text-muted-foreground">
                        {override.enabled ? t("启用") : t("停用")}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeWorkspaceOverride(entry, override.workspaceId)}
                        className="rounded border border-border px-1 text-[10px]"
                      >
                        {t("移除")}
                      </button>
                    </div>
                  ))}
                  <div className="flex items-center gap-1">
                    <input
                      aria-label={t("工作区路径")}
                      value={workspaceInputs[entry.serverId] ?? ""}
                      onChange={(event) =>
                        setWorkspaceInputs((current) => ({
                          ...current,
                          [entry.serverId]: event.target.value,
                        }))
                      }
                      placeholder="C:\\work"
                      className="min-w-0 flex-1 rounded border border-input bg-background px-1.5 py-0.5 font-mono text-[11px]"
                    />
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => addWorkspaceOverride(entry, false)}
                      className="rounded border border-border px-1.5 py-0.5 text-[10px] disabled:opacity-50"
                    >
                      {t("在此工作区停用")}
                    </button>
                  </div>
                </div>
              </li>
            ))}
        </ul>
      )}
    </section>
  );
}
