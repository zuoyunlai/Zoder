import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../../i18n";
import { logError } from "../../log";
import { errorText as errorMessage } from "../../errors";
import {
  applyMcpImports,
  clearMcpGrant,
  deleteMcpRegistryEntry,
  diagnoseMcpRegistryEntry,
  listBackends,
  listMcpGrants,
  listMcpRegistry,
  mcpOauthBegin,
  mcpOauthCompleteLoopback,
  mcpOauthCompletePaste,
  mcpOauthSignOut,
  mcpOauthStatus,
  mcpSecretClear,
  mcpSecretPresent,
  mcpSecretSet,
  saveMcpRegistryEntry,
  scanMcpImports,
  setMcpGrant,
} from "../../backendAdmin";
import { useAppStore } from "../../state/store";
import { backendLabel, type BackendProfile } from "../../backendProfiles";
import {
  loadMcpServers,
  migrateLegacyMcpServers,
  type McpGrantsFile,
  type McpImportCandidate,
  type McpOAuthStatus,
  type McpRegistryEntry,
  type McpRegistryFile,
} from "../../mcp";

const HOST = "local";

interface EntryForm {
  editing: boolean;
  hostId: string;
  serverId: string;
  name: string;
  transport: "stdio" | "http";
  command: string;
  args: string;
  cwd: string;
  url: string;
  envNames: string;
  headerNames: string;
  oauth: boolean;
  status: McpRegistryEntry["status"];
  source: McpRegistryEntry["source"];
  workspaceOverrides: McpRegistryEntry["workspaceOverrides"];
}

function emptyForm(): EntryForm {
  return {
    editing: false,
    hostId: HOST,
    serverId: "",
    name: "",
    transport: "stdio",
    command: "",
    args: "",
    cwd: "",
    url: "",
    envNames: "",
    headerNames: "",
    oauth: false,
    status: "ok",
    source: "manual",
    workspaceOverrides: [],
  };
}

function formFromEntry(entry: McpRegistryEntry): EntryForm {
  return {
    editing: true,
    hostId: entry.hostId,
    serverId: entry.serverId,
    name: entry.name,
    transport: entry.transport === "http" ? "http" : "stdio",
    command: entry.command,
    args: entry.args.join("\n"),
    cwd: entry.cwd,
    url: entry.url,
    envNames: entry.envNames.join(","),
    headerNames: entry.headerNames.join(","),
    oauth: entry.oauth,
    status: entry.status,
    source: entry.source,
    workspaceOverrides: entry.workspaceOverrides,
  };
}

function fieldNames(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function entryFromForm(form: EntryForm): McpRegistryEntry {
  return {
    hostId: form.hostId,
    serverId: form.serverId.trim(),
    name: form.name.trim(),
    transport: form.transport,
    command: form.command.trim(),
    args: form.args
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
    cwd: form.cwd.trim(),
    url: form.url.trim(),
    envNames: fieldNames(form.envNames),
    headerNames: fieldNames(form.headerNames),
    workspaceOverrides: form.workspaceOverrides,
    status: form.status || "ok",
    oauth: form.transport === "http" && form.oauth,
    source: form.source || "manual",
  };
}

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

function secretFieldKey(hostId: string, serverId: string, field: string): string {
  return `${hostId}:${serverId}:${field}`;
}

/**
 * Shared MCP registry panel (P2 T027): one list per host, per-backend grants,
 * sparse workspace overrides, status diagnostics, add/edit entries, secret
 * value editing (values go straight to the credential manager and are never
 * read back) and the one-time legacy localStorage migration.
 */
export function McpRegistrySettings() {
  const t = useT();
  const [registry, setRegistry] = useState<McpRegistryFile | null>(null);
  const [grants, setGrants] = useState<McpGrantsFile | null>(null);
  const [profiles, setProfiles] = useState<BackendProfile[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<EntryForm | null>(null);
  const [workspaceInputs, setWorkspaceInputs] = useState<Record<string, string>>({});
  const [secretPresence, setSecretPresence] = useState<Record<string, boolean>>({});
  const [secretInputs, setSecretInputs] = useState<Record<string, string>>({});
  const workspace = useAppStore((state) => state.workspace);
  const [host, setHost] = useState(HOST);
  const [grantConfirm, setGrantConfirm] = useState<{
    entry: McpRegistryEntry;
    backendId: string;
  } | null>(null);
  const [oauthStatus, setOauthStatus] = useState<Record<string, McpOAuthStatus>>({});
  const [oauthPending, setOauthPending] = useState<{
    hostId: string;
    serverId: string;
    state: string;
  } | null>(null);
  const [pasteInputs, setPasteInputs] = useState<Record<string, string>>({});
  const [imports, setImports] = useState<McpImportCandidate[] | null>(null);
  const [importSelected, setImportSelected] = useState<Record<string, boolean>>({});
  const [importMode, setImportMode] = useState<"copy" | "move">("copy");
  const [hasLegacy, setHasLegacy] = useState(() => {
    try {
      return loadMcpServers().length > 0;
    } catch {
      return false;
    }
  });

  const refreshPresence = useCallback(async (entries: McpRegistryEntry[]) => {
    const next: Record<string, boolean> = {};
    for (const entry of entries) {
      for (const name of entry.envNames) {
        const field = `env.${name}`;
        try {
          next[secretFieldKey(entry.hostId, entry.serverId, field)] = await mcpSecretPresent({
            hostId: entry.hostId,
            serverId: entry.serverId,
            field,
          });
        } catch {
          next[secretFieldKey(entry.hostId, entry.serverId, field)] = false;
        }
      }
      for (const name of entry.headerNames) {
        const field = `header.${name}`;
        try {
          next[secretFieldKey(entry.hostId, entry.serverId, field)] = await mcpSecretPresent({
            hostId: entry.hostId,
            serverId: entry.serverId,
            field,
          });
        } catch {
          next[secretFieldKey(entry.hostId, entry.serverId, field)] = false;
        }
      }
    }
    setSecretPresence(next);
  }, []);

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
      void refreshPresence(nextRegistry.entries);
      for (const entry of nextRegistry.entries) {
        if (entry.oauth && entry.transport === "http") {
          mcpOauthStatus(entry.hostId, entry.serverId)
            .then((status) =>
              setOauthStatus((current) => ({
                ...current,
                [secretFieldKey(entry.hostId, entry.serverId, "oauth")]: status,
              })),
            )
            .catch(() => {});
        }
      }
    } catch (loadError) {
      logError("mcp-registry-load", loadError);
      setError(errorMessage(loadError));
    }
  }, [refreshPresence]);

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

  function requestGrantToggle(entry: McpRegistryEntry, backendId: string) {
    setError(null);
    setGrantConfirm({ entry, backendId });
  }

  function confirmGrantToggle() {
    if (!grantConfirm) return;
    const { entry, backendId } = grantConfirm;
    setGrantConfirm(null);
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
      if (
        entry.serverId === "zoder" &&
        entry.hostId === "local" &&
        workspace
      ) {
        try {
          await invoke("zoder_stub_sync", { workspace });
        } catch (syncError) {
          logError("zoder-stub-sync", syncError);
        }
      }
    });
  }

  function startOAuth(entry: McpRegistryEntry) {
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        const start = await mcpOauthBegin(entry.hostId, entry.serverId);
        setOauthPending({
          hostId: entry.hostId,
          serverId: entry.serverId,
          state: start.state,
        });
        try {
          const status = await mcpOauthCompleteLoopback(start.state);
          setOauthStatus((current) => ({
            ...current,
            [secretFieldKey(entry.hostId, entry.serverId, "oauth")]: status,
          }));
          setNotice(t("OAuth 登录完成"));
        } catch (loopbackError) {
          logError("mcp-oauth-loopback", loopbackError);
          setError(errorMessage(loopbackError));
        } finally {
          setOauthPending((pending) =>
            pending?.state === start.state ? null : pending,
          );
        }
      } catch (startError) {
        logError("mcp-oauth-start", startError);
        setError(errorMessage(startError));
      }
    })();
  }

  function completeOAuthPaste(entry: McpRegistryEntry) {
    if (!oauthPending) return;
    const key = secretFieldKey(entry.hostId, entry.serverId, "paste");
    const callback = (pasteInputs[key] ?? "").trim();
    if (!callback) return;
    void run("oauth-paste", async () => {
      const status = await mcpOauthCompletePaste(oauthPending.state, callback);
      setOauthStatus((current) => ({
        ...current,
        [secretFieldKey(entry.hostId, entry.serverId, "oauth")]: status,
      }));
      setOauthPending(null);
      setPasteInputs((current) => ({ ...current, [key]: "" }));
      setNotice(t("OAuth 登录完成"));
    });
  }

  function signOutOAuth(entry: McpRegistryEntry) {
    void run("oauth-sign-out", async () => {
      await mcpOauthSignOut(entry.hostId, entry.serverId);
      setOauthStatus((current) => ({
        ...current,
        [secretFieldKey(entry.hostId, entry.serverId, "oauth")]: {
          signedIn: false,
          needsReauth: false,
        },
      }));
      setNotice(t("已退出 OAuth 登录"));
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

  function saveForm() {
    if (!form) return;
    const entry = entryFromForm(form);
    void run("form", async () => {
      await saveMcpRegistryEntry(entry);
      setForm(null);
      setNotice(t("已保存 MCP 服务器"));
    });
  }

  function saveSecret(entry: McpRegistryEntry, field: string) {
    const key = secretFieldKey(entry.hostId, entry.serverId, field);
    const value = secretInputs[key] ?? "";
    if (!value) return;
    void run(`secret:${key}`, async () => {
      await mcpSecretSet({
        hostId: entry.hostId,
        serverId: entry.serverId,
        field,
        value,
      });
      setSecretInputs((current) => ({ ...current, [key]: "" }));
      setNotice(t("密钥已保存到系统凭据库"));
    });
  }

  function clearSecret(entry: McpRegistryEntry, field: string) {
    const key = secretFieldKey(entry.hostId, entry.serverId, field);
    void run(`secret:${key}`, async () => {
      await mcpSecretClear({
        hostId: entry.hostId,
        serverId: entry.serverId,
        field,
      });
      setNotice(t("密钥已清除"));
    });
  }

  function scanImports() {
    void run("import-scan", async () => {
      const scan = await scanMcpImports(workspace || undefined);
      setImports(scan);
      setImportSelected({});
      setImportMode("copy");
      setNotice(t("已扫描到 {count} 个可导入的 MCP 配置").replace("{count}", String(scan.length)));
    });
  }

  function selectedImports() {
    return (imports ?? []).filter(
      (item) => item.trusted && importSelected[item.origin + "|" + item.name],
    );
  }

  function runImport() {
    if (!imports) return;
    const selected = selectedImports();
    if (selected.length === 0) return;
    void run("import-apply", async () => {
      const result = await applyMcpImports({
        candidates: selected,
        mode: importMode,
        confirm: true,
      });
      setImports(null);
      setImportSelected({});
      setImportMode("copy");
      setNotice(
        t("已导入 {count} 个 MCP 配置，备份 {backups} 份")
          .replace("{count}", String(result.imported))
          .replace("{backups}", String(result.backups.length)),
      );
    });
  }

  function migrateLegacy() {
    void run("migrate", async () => {
      const outcome = await migrateLegacyMcpServers(
        (command, args) => invoke(command, args),
      );
      setNotice(
        t("已迁移 {migrated} 个旧 MCP 配置，跳过 {skipped} 个").replace(
          "{migrated}",
          String(outcome.migrated),
        ).replace("{skipped}", String(outcome.skipped)),
      );
      setHasLegacy(false);
    });
  }

  // The backend list already includes the bundled backend flagged `builtin`.
  const backends = profiles.map((profile) => ({
    id: profile.id,
    name: backendLabel(profile, t),
  }));
  const hosts = Array.from(
    new Set([HOST, ...(registry?.entries.map((entry) => entry.hostId) ?? [])]),
  ).sort();
  const hostEntries = (registry?.entries ?? []).filter(
    (entry) => entry.hostId === host,
  );
  const grantConfirmBackend = grantConfirm
    ? backends.find((backend) => backend.id === grantConfirm.backendId)?.name ??
      grantConfirm.backendId
    : "";
  const grantConfirmRevoking =
    grantConfirm !== null && hasGrant(grantConfirm.entry, grantConfirm.backendId);

  return (
    <section className="space-y-3 rounded-md border border-border bg-background/60 p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium">{t("MCP 注册与后端授权")}</h3>
          <p className="text-[11px] text-muted-foreground">
            {t("按 host 集中管理；秘密只保存名称并由系统凭据库持有，未授予的后端不会收到条目。")}
          </p>
          <p role="note" className="text-[11px] text-muted-foreground">
            {t("旧版本地 MCP 配置迁移时会自动授予 goose（内置）；该授权与其他后端一样可在此查看并撤销。")}
          </p>
        </div>
        <div className="flex shrink-0 items-start gap-1">
          <label className="text-[11px]">
            <span className="sr-only">{t("Host")}</span>
            <select
              aria-label={t("Host")}
              value={host}
              onChange={(event) => setHost(event.target.value)}
              className="rounded border border-border bg-background px-1.5 py-0.5 text-[11px]"
            >
              {hosts.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={busy !== null}
            onClick={scanImports}
            className="rounded border border-border px-2 py-0.5 text-[11px] disabled:opacity-50"
          >
            {t("扫描本机配置")}
          </button>
          {hasLegacy ? (
            <button
              type="button"
              disabled={busy !== null}
              onClick={migrateLegacy}
              className="rounded border border-border px-2 py-0.5 text-[11px] disabled:opacity-50"
            >
              {t("迁移旧 MCP 配置")}
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => setForm(form ? null : { ...emptyForm(), hostId: host })}
            className="rounded border border-border px-2 py-0.5 text-[11px] disabled:opacity-50"
          >
            {form ? t("取消") : t("添加服务器")}
          </button>
        </div>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {imports ? (
        <div className="space-y-2 rounded border border-border p-2 text-xs">
          <p className="text-muted-foreground">
            {t("私密值不会随导入复制；导入前会先备份原配置文件。")}
          </p>
          <label className="flex items-center gap-1">
            <span>{t("导入方式")}</span>
            <select
              aria-label={t("导入方式")}
              value={importMode}
              onChange={(event) =>
                setImportMode(event.target.value === "move" ? "move" : "copy")
              }
              className="rounded border border-input bg-background px-1.5 py-0.5"
            >
              <option value="copy">{t("复制（保留原配置）")}</option>
              <option value="move">{t("移动（从原配置移除所选条目）")}</option>
            </select>
          </label>
          {importMode === "move" ? (
            <p role="note" className="text-[11px] text-amber-600 dark:text-amber-400">
              {t("移动前会备份原配置文件；只删除你勾选的条目。")}
            </p>
          ) : null}
          {imports.length === 0 ? (
            <p className="text-muted-foreground">{t("没有找到可导入的 MCP 配置")}</p>
          ) : (
            <ul className="space-y-1">
              {imports.map((item) => {
                const key = item.origin + "|" + item.name;
                return (
                  <li key={key} className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      aria-label={item.name}
                      disabled={!item.trusted || busy !== null}
                      checked={Boolean(item.trusted && importSelected[key])}
                      onChange={(event) =>
                        setImportSelected((current) => ({
                          ...current,
                          [key]: event.target.checked,
                        }))
                      }
                    />
                    <div className="min-w-0">
                      <p>
                        <span className="font-medium">{item.name}</span>
                        <span className="ml-1 text-muted-foreground">({item.source})</span>
                      </p>
                      <p className="truncate font-mono text-[11px] text-muted-foreground">
                        {item.transport === "http" ? item.url : `${item.command} ${item.args.join(" ")}`}
                      </p>
                      <p className="truncate font-mono text-[10px] text-muted-foreground">
                        {item.origin}
                      </p>
                      {item.hasSecretValues ? (
                        <p className="text-[11px] text-amber-600 dark:text-amber-400">
                          {t("包含私密值，仅导入名称，请导入后重新设置值")}
                        </p>
                      ) : null}
                      {!item.trusted ? (
                        <p className="text-[11px] text-destructive">
                          {t("工作区未受信任，不能导入")}
                        </p>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="flex justify-end gap-1">
            <button
              type="button"
              onClick={() => setImports(null)}
              className="rounded border border-border px-2 py-0.5 text-[11px]"
            >
              {t("取消")}
            </button>
            <button
              type="button"
              disabled={busy !== null || selectedImports().length === 0}
              onClick={runImport}
              className="rounded bg-primary px-2 py-0.5 text-[11px] text-primary-foreground disabled:opacity-50"
            >
              {t("导入所选")}
            </button>
          </div>
        </div>
      ) : null}
      {form ? (
        <div className="space-y-2 rounded border border-border p-2 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span>{t("服务器 ID")}</span>
              <input
                aria-label={t("服务器 ID")}
                disabled={form.editing}
                value={form.serverId}
                onChange={(event) => setForm({ ...form, serverId: event.target.value })}
                className="mt-1 w-full rounded border border-input bg-background px-1.5 py-0.5 font-mono text-[11px]"
              />
            </label>
            <label className="block">
              <span>{t("显示名称")}</span>
              <input
                aria-label={t("显示名称")}
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                className="mt-1 w-full rounded border border-input bg-background px-1.5 py-0.5 text-[11px]"
              />
            </label>
            <label className="block">
              <span>{t("传输方式")}</span>
              <select
                aria-label={t("传输方式")}
                value={form.transport}
                onChange={(event) =>
                  setForm({
                    ...form,
                    transport: event.target.value === "http" ? "http" : "stdio",
                  })
                }
                className="mt-1 w-full rounded border border-input bg-background px-1.5 py-0.5 text-[11px]"
              >
                <option value="stdio">stdio</option>
                <option value="http">http</option>
              </select>
            </label>
            {form.transport === "stdio" ? (
              <>
                <label className="block">
                  <span>{t("命令")}</span>
                  <input
                    aria-label={t("命令")}
                    value={form.command}
                    onChange={(event) => setForm({ ...form, command: event.target.value })}
                    className="mt-1 w-full rounded border border-input bg-background px-1.5 py-0.5 font-mono text-[11px]"
                  />
                </label>
                <label className="col-span-2 block">
                  <span>{t("参数（每行一个）")}</span>
                  <textarea
                    aria-label={t("参数（每行一个）")}
                    value={form.args}
                    rows={2}
                    onChange={(event) => setForm({ ...form, args: event.target.value })}
                    className="mt-1 w-full rounded border border-input bg-background px-1.5 py-0.5 font-mono text-[11px]"
                  />
                </label>
                <label className="col-span-2 block">
                  <span>{t("工作目录")}</span>
                  <input
                    aria-label={t("工作目录")}
                    value={form.cwd}
                    onChange={(event) => setForm({ ...form, cwd: event.target.value })}
                    className="mt-1 w-full rounded border border-input bg-background px-1.5 py-0.5 font-mono text-[11px]"
                  />
                </label>
                <label className="col-span-2 block">
                  <span>{t("环境变量名称（逗号分隔）")}</span>
                  <input
                    aria-label={t("环境变量名称（逗号分隔）")}
                    value={form.envNames}
                    onChange={(event) => setForm({ ...form, envNames: event.target.value })}
                    className="mt-1 w-full rounded border border-input bg-background px-1.5 py-0.5 font-mono text-[11px]"
                  />
                </label>
              </>
            ) : (
              <>
                <label className="col-span-2 block">
                  <span>{t("服务器地址")}</span>
                  <input
                    aria-label={t("服务器地址")}
                    value={form.url}
                    onChange={(event) => setForm({ ...form, url: event.target.value })}
                    className="mt-1 w-full rounded border border-input bg-background px-1.5 py-0.5 font-mono text-[11px]"
                  />
                </label>
                <label className="col-span-2 block">
                  <span>{t("Header 名称（逗号分隔）")}</span>
                  <input
                    aria-label={t("Header 名称（逗号分隔）")}
                    value={form.headerNames}
                    onChange={(event) => setForm({ ...form, headerNames: event.target.value })}
                    className="mt-1 w-full rounded border border-input bg-background px-1.5 py-0.5 font-mono text-[11px]"
                  />
                </label>
                <label className="col-span-2 flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={form.oauth}
                    onChange={(event) => setForm({ ...form, oauth: event.target.checked })}
                  />
                  <span>{t("使用 OAuth 登录")}</span>
                </label>
              </>
            )}
          </div>
          <div className="flex justify-end gap-1">
            <button
              type="button"
              disabled={busy !== null}
              onClick={saveForm}
              className="rounded bg-primary px-2 py-0.5 text-[11px] text-primary-foreground disabled:opacity-50"
            >
              {t("保存服务器")}
            </button>
          </div>
        </div>
      ) : null}
      {!registry || !grants ? (
        <p className="text-xs text-muted-foreground">{t("正在加载…")}</p>
      ) : registry.entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("还没有注册的 MCP 服务器。")}</p>
      ) : (
        <ul className="space-y-2">
          {hostEntries.map((entry) => {
              const fields = [
                ...entry.envNames.map((name) => ({ name, field: `env.${name}` })),
                ...entry.headerNames.map((name) => ({ name, field: `header.${name}` })),
              ];
              return (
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
                    <div className="flex shrink-0 gap-1">
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(`${entry.serverId}:diagnose`, async () => {
                            await diagnoseMcpRegistryEntry(
                              entry.hostId,
                              entry.serverId,
                            );
                          })
                        }
                        className="rounded border border-border px-2 py-0.5 text-[11px] disabled:opacity-50"
                      >
                        {t("检查状态")}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => setForm(formFromEntry(entry))}
                        className="rounded border border-border px-2 py-0.5 text-[11px] disabled:opacity-50"
                      >
                        {t("编辑")}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(`${entry.serverId}:delete`, async () => {
                            await deleteMcpRegistryEntry(entry.hostId, entry.serverId);
                          })
                        }
                        className="rounded border border-border px-2 py-0.5 text-[11px] disabled:opacity-50"
                      >
                        {t("删除")}
                      </button>
                    </div>
                  </div>

                  <div className="mt-2 flex flex-wrap gap-2">
                    {backends.map((backend) => (
                      <label key={backend.id} className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          disabled={busy !== null}
                          checked={hasGrant(entry, backend.id)}
                          onChange={() => requestGrantToggle(entry, backend.id)}
                        />
                        <span>{backend.name}</span>
                      </label>
                    ))}
                  </div>

                  {grantConfirm &&
                  grantConfirm.entry.hostId === entry.hostId &&
                  grantConfirm.entry.serverId === entry.serverId ? (
                    <div
                      role="dialog"
                      aria-label={t("确认授权")}
                      className="mt-2 space-y-1 rounded border border-border bg-background p-2 text-[11px]"
                    >
                      <p>
                        {grantConfirmRevoking
                          ? t("将撤销 {backend} 对 {name} 的授权。")
                              .replace("{backend}", grantConfirmBackend)
                              .replace("{name}", entry.name)
                          : t("将 {name} 授予 {backend}。")
                              .replace("{name}", entry.name)
                              .replace("{backend}", grantConfirmBackend)}
                      </p>
                      <p className="truncate font-mono text-muted-foreground">
                        {entry.transport === "http"
                          ? entry.url
                          : `${entry.command} ${entry.args.join(" ")}`}
                      </p>
                      {[...entry.envNames, ...entry.headerNames].length > 0 ? (
                        <p className="text-muted-foreground">
                          {t("涉及字段：{fields}").replace(
                            "{fields}",
                            [...entry.envNames, ...entry.headerNames].join(", "),
                          )}
                        </p>
                      ) : null}
                      <p className="text-muted-foreground">
                        {t("密钥值不会显示或写入配置；授权后凭据会在后端进程内存中解析并注入。")}
                      </p>
                      <div className="flex justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => setGrantConfirm(null)}
                          className="rounded border border-border px-2 py-0.5"
                        >
                          {t("取消")}
                        </button>
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={confirmGrantToggle}
                          className="rounded bg-primary px-2 py-0.5 text-primary-foreground disabled:opacity-50"
                        >
                          {grantConfirmRevoking ? t("确认撤销") : t("确认授予")}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {entry.transport === "http" && entry.oauth ? (
                    <div className="mt-2 space-y-1 rounded border border-border p-2 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span>
                          OAuth：
                          {oauthStatus[secretFieldKey(entry.hostId, entry.serverId, "oauth")]
                            ?.signedIn
                            ? oauthStatus[
                                secretFieldKey(entry.hostId, entry.serverId, "oauth")
                              ]?.needsReauth
                              ? t("需要重新授权")
                              : t("已登录")
                            : t("未登录")}
                        </span>
                        <div className="flex gap-1">
                          {oauthStatus[secretFieldKey(entry.hostId, entry.serverId, "oauth")]
                            ?.signedIn ? (
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => signOutOAuth(entry)}
                              className="rounded border border-border px-2 py-0.5 disabled:opacity-50"
                            >
                              {t("退出登录")}
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => startOAuth(entry)}
                              className="rounded border border-border px-2 py-0.5 disabled:opacity-50"
                            >
                              {t("OAuth 登录")}
                            </button>
                          )}
                        </div>
                      </div>
                      {oauthPending &&
                      oauthPending.hostId === entry.hostId &&
                      oauthPending.serverId === entry.serverId ? (
                        <div className="space-y-1">
                          <p className="text-muted-foreground">
                            {t("等待浏览器完成授权…")}
                          </p>
                          <div className="flex gap-1">
                            <input
                              aria-label={t("粘贴回调地址")}
                              value={
                                pasteInputs[
                                  secretFieldKey(entry.hostId, entry.serverId, "paste")
                                ] ?? ""
                              }
                              onChange={(event) =>
                                setPasteInputs((current) => ({
                                  ...current,
                                  [secretFieldKey(entry.hostId, entry.serverId, "paste")]:
                                    event.target.value,
                                }))
                              }
                              placeholder="http://127.0.0.1:…/callback?code=…&state=…"
                              className="min-w-0 flex-1 rounded border border-input bg-background px-1.5 py-0.5 font-mono text-[10px]"
                            />
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => completeOAuthPaste(entry)}
                              className="rounded border border-border px-1.5 py-0.5 text-[10px] disabled:opacity-50"
                            >
                              {t("提交回调")}
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {fields.length > 0 ? (
                    <div className="mt-2 space-y-1">
                      {fields.map(({ name, field }) => {
                        const key = secretFieldKey(entry.hostId, entry.serverId, field);
                        const present = secretPresence[key];
                        return (
                          <div key={field} className="flex items-center gap-1 text-[11px]">
                            <span className="w-28 shrink-0 truncate font-mono">{name}</span>
                            <span className="w-14 shrink-0 text-muted-foreground">
                              {present ? t("已设置") : t("未设置")}
                            </span>
                            <input
                              type="password"
                              aria-label={t("设置 {name} 的值", { name })}
                              value={secretInputs[key] ?? ""}
                              onChange={(event) =>
                                setSecretInputs((current) => ({
                                  ...current,
                                  [key]: event.target.value,
                                }))
                              }
                              placeholder="••••••"
                              className="min-w-0 flex-1 rounded border border-input bg-background px-1.5 py-0.5 font-mono text-[11px]"
                            />
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => saveSecret(entry, field)}
                              className="rounded border border-border px-1.5 py-0.5 text-[10px] disabled:opacity-50"
                            >
                              {t("保存值")}
                            </button>
                            {present ? (
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() => clearSecret(entry, field)}
                                className="rounded border border-border px-1.5 py-0.5 text-[10px] disabled:opacity-50"
                              >
                                {t("清除值")}
                              </button>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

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
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => addWorkspaceOverride(entry, true)}
                        className="rounded border border-border px-1.5 py-0.5 text-[10px] disabled:opacity-50"
                      >
                        {t("在此工作区启用")}
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
        </ul>
      )}
    </section>
  );
}
