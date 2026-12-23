import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { useCapability } from "../../backendCapabilities";
import { useT } from "../../i18n";
import { connectionStatus } from "../../mcpAuth";
import { useAppStore } from "../../state/store";
import {
  formatArgs,
  loadMcpServers,
  parseArgs,
  parseEnv,
  parseMcpConfig,
  saveMcpServers,
  type McpServerConfig,
  type McpTransport,
} from "../../mcp";
import { UnsupportedNotice } from "../UnsupportedNotice";
import { useFeature } from "../../features";
import { McpRegistrySettings } from "./McpRegistrySettings";

function formatRecord(record: Record<string, string>): string {
  return Object.entries(record)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

export function McpSettings() {
  const t = useT();
  const sharedLibrary = useFeature("SharedLibrary");
  const currentId = useAppStore((state) => state.currentId);
  const listTools = useAppStore((state) => state.listTools);
  const toolsOff = useCapability("tools") === "off";
  const [servers, setServers] = useState<McpServerConfig[]>(loadMcpServers);
  const [statuses, setStatuses] = useState<
    Record<string, "checking" | "connected" | "missing">
  >({});
  const [editingName, setEditingName] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<McpTransport>("stdio");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState("");
  const [url, setUrl] = useState("");
  const [headers, setHeaders] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");

  function update(next: McpServerConfig[]) {
    setServers(next);
    saveMcpServers(next);
  }

  async function testConnection(server: McpServerConfig) {
    if (!currentId || toolsOff) return;
    setStatuses((previous) => ({ ...previous, [server.name]: "checking" }));
    try {
      const tools = await listTools(currentId);
      setStatuses((previous) => ({
        ...previous,
        [server.name]: connectionStatus(tools, server.name),
      }));
    } catch {
      setStatuses((previous) => ({ ...previous, [server.name]: "missing" }));
    }
  }

  function reset() {
    setName("");
    setTransport("stdio");
    setCommand("");
    setArgs("");
    setEnv("");
    setUrl("");
    setHeaders("");
  }

  function buildServer(trimmedName: string): McpServerConfig | null {
    if (transport === "http") {
      const trimmedUrl = url.trim();
      if (!trimmedUrl) {
        setMessage(t("HTTP 地址不能为空"));
        return null;
      }
      return {
        name: trimmedName,
        transport: "http",
        command: "",
        args: [],
        url: trimmedUrl,
        headers: parseEnv(headers),
        env: {},
      };
    }

    const trimmedCommand = command.trim();
    if (!trimmedCommand) {
      setMessage(t("命令不能为空"));
      return null;
    }
    return {
      name: trimmedName,
      transport: "stdio",
      command: trimmedCommand,
      args: parseArgs(args),
      url: "",
      headers: {},
      env: parseEnv(env),
    };
  }

  function submit() {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setMessage(t("名称不能为空"));
      return;
    }
    const duplicate = servers.some(
      (server) =>
        server.name === trimmedName && server.name !== editingName,
    );
    if (duplicate) {
      setMessage(t("已存在同名 MCP 服务器"));
      return;
    }

    const server = buildServer(trimmedName);
    if (!server) return;

    const existing = editingName
      ? servers.find((item) => item.name === editingName)
      : undefined;
    if (existing?.enabled === false) server.enabled = false;

    if (editingName) {
      update(
        servers.map((existing) =>
          existing.name === editingName ? server : existing,
        ),
      );
      setMessage(t("已保存修改，新建或重新打开会话后生效"));
    } else {
      update([...servers, server]);
      setMessage(t("已添加，新建或重新打开会话后生效"));
    }
    setEditingName(null);
    reset();
  }

  function startEdit(server: McpServerConfig) {
    setEditingName(server.name);
    setName(server.name);
    setTransport(server.transport);
    setCommand(server.command);
    setArgs(formatArgs(server.args));
    setEnv(formatRecord(server.env));
    setUrl(server.url);
    setHeaders(formatRecord(server.headers));
    setMessage(null);
  }

  function cancelEdit() {
    setEditingName(null);
    reset();
    setMessage(null);
  }

  function remove(serverName: string) {
    if (!window.confirm(t("移除 MCP 服务器“{name}”？", { name: serverName }))) {
      return;
    }
    update(servers.filter((server) => server.name !== serverName));
    if (editingName === serverName) cancelEdit();
    setMessage(t("已移除，新建或重新打开会话后生效"));
  }

  function toggleEnabled(server: McpServerConfig) {
    const enabled = server.enabled === false;
    update(
      servers.map((item) =>
        item.name === server.name ? { ...item, enabled } : item,
      ),
    );
    setMessage(t("已保存修改，新建或重新打开会话后生效"));
  }

  function importServers() {
    const parsed = parseMcpConfig(importText);
    if (!parsed) {
      setMessage(t("JSON 解析失败，请检查格式"));
      return;
    }
    const existing = new Set(servers.map((server) => server.name));
    const additions = parsed.filter((server) => !existing.has(server.name));
    if (additions.length === 0) {
      setMessage(t("已存在同名 MCP 服务器"));
      return;
    }
    update([...servers, ...additions]);
    setMessage(t("已添加，新建或重新打开会话后生效"));
    setImportOpen(false);
    setImportText("");
  }

  async function exportServers() {
    const mcpServers: Record<string, unknown> = {};
    for (const server of servers) {
      if (server.transport === "http") {
        mcpServers[server.name] = {
          url: server.url,
          headers: Object.fromEntries(
            Object.keys(server.headers).map((key) => [key, ""]),
          ),
        };
      } else {
        mcpServers[server.name] = {
          command: server.command,
          args: server.args,
          env: Object.fromEntries(
            Object.keys(server.env).map((key) => [key, ""]),
          ),
        };
      }
    }
    try {
      await navigator.clipboard.writeText(
        JSON.stringify({ mcpServers }, null, 2),
      );
      setMessage(t("已复制"));
    } catch {
      setMessage(t("复制失败"));
    }
  }

  const filtered = servers.filter((server) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return [server.name, server.command, server.url, ...server.args]
      .join(" ")
      .toLowerCase()
      .includes(needle);
  });

  return (
    <div className="space-y-4 text-sm">
      {sharedLibrary ? <McpRegistrySettings /> : null}
      {/* `tools` is the goose extension used only by the local test-connection
          action; the shared registry above is gated by SharedLibrary and the
          local list stays editable for the bundled goose fallback. */}
      {toolsOff ? <UnsupportedNotice capability="tools" /> : null}
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {t("MCP 服务器按会话启动，配置保存在本机；新建会话或重新打开会话后生效。")}
        </p>
        {!importOpen ? (
          <span className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => void exportServers()}
              disabled={servers.length === 0}
              className="rounded-md border border-border px-2 py-0.5 text-xs disabled:opacity-50"
            >
              {t("导出")}
            </button>
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="rounded-md border border-border px-2 py-0.5 text-xs"
            >
              {t("导入")}
            </button>
          </span>
        ) : null}
      </div>

      <p
        role="note"
        className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
      >
        {sharedLibrary
          ? t("共享库已启用：旧版本地配置仅用于迁移与回滚；各后端收到的条目由上方共享库授权决定。")
          : t("共享库未启用：仅 goose（内置）自动继承这里的本地 MCP 配置，外部后端不会收到这些条目。")}
      </p>

      {importOpen ? (
        <div className="space-y-2 rounded-md border border-border bg-background/60 p-3">
          <textarea
            aria-label={t("导入")}
            value={importText}
            onChange={(event) => setImportText(event.target.value)}
            rows={6}
            placeholder={
              '{"mcpServers": {"filesystem": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:\\\\work"]}}}'
            }
            className="w-full resize-y rounded-md border border-input bg-background p-2 font-mono text-xs"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setImportOpen(false);
                setImportText("");
              }}
              className="rounded-md border border-border px-3 py-1 text-xs"
            >
              {t("取消")}
            </button>
            <button
              type="button"
              onClick={importServers}
              disabled={!importText.trim()}
              className="rounded-md bg-primary px-3 py-1 text-xs text-primary-foreground disabled:opacity-50"
            >
              {t("导入")}
            </button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label={t("搜索 MCP 服务器")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("搜索名称、命令或地址")}
          className="min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-1.5 text-xs"
        />
        <span className="text-xs text-muted-foreground">
          {t("{count} 个服务器", { count: filtered.length })}
        </span>
      </div>

      <div className="space-y-2 rounded-md border border-border bg-background/60 p-3">
        {editingName ? (
          <p className="text-xs font-medium">{t("正在编辑：{name}", { name: editingName })}</p>
        ) : null}
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs text-muted-foreground">{t("名称")}</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="filesystem"
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-xs text-muted-foreground">{t("传输方式")}</span>
            <select
              aria-label={t("传输方式")}
              value={transport}
              onChange={(event) =>
                setTransport(event.target.value as McpTransport)
              }
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            >
              <option value="stdio">stdio</option>
              <option value="http">http</option>
            </select>
          </label>
        </div>

        {transport === "http" ? (
          <>
            <label className="block">
              <span className="text-xs text-muted-foreground">{t("HTTP 地址")}</span>
              <input
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://example.com/mcp"
                className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
              />
            </label>
            <label className="block">
              <span className="text-xs text-muted-foreground">
                {t("请求头（每行 KEY=VALUE）")}
              </span>
              <textarea
                value={headers}
                onChange={(event) => setHeaders(event.target.value)}
                rows={2}
                className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
              />
            </label>
          </>
        ) : (
          <>
            <label className="block">
              <span className="text-xs text-muted-foreground">{t("命令")}</span>
              <input
                value={command}
                onChange={(event) => setCommand(event.target.value)}
                placeholder="npx"
                className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
              />
            </label>
            <label className="block">
              <span className="text-xs text-muted-foreground">
                {t("参数（空格分隔）")}
              </span>
              <input
                value={args}
                onChange={(event) => setArgs(event.target.value)}
                placeholder="-y @modelcontextprotocol/server-filesystem C:\work"
                className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
              />
            </label>
            <label className="block">
              <span className="text-xs text-muted-foreground">
                {t("环境变量（每行 KEY=VALUE）")}
              </span>
              <textarea
                value={env}
                onChange={(event) => setEnv(event.target.value)}
                rows={2}
                className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
              />
            </label>
          </>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={submit}
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
          >
            {editingName ? t("保存修改") : t("添加")}
          </button>
          {editingName ? (
            <button
              type="button"
              onClick={cancelEdit}
              className="rounded-md border border-border px-3 py-1.5 text-sm"
            >
              {t("取消编辑")}
            </button>
          ) : null}
        </div>
        {message ? (
          <p className="text-xs text-muted-foreground">{message}</p>
        ) : null}
      </div>

      <div className="space-y-1">
        {servers.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("还没有配置 MCP 服务器。")}</p>
        ) : filtered.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            {t("没有匹配的 MCP 服务器")}
          </p>
        ) : (
          filtered.map((server) => {
            const enabled = server.enabled !== false;
            return (
            <div
              key={server.name}
              className={`flex items-start justify-between gap-2 rounded-md border border-border bg-background/60 p-3 ${
                enabled ? "" : "opacity-60"
              }`}
            >
              <div className="min-w-0">
                <p className="font-medium">
                  {server.name}{" "}
                  <span className="text-xs font-normal text-muted-foreground">
                    {server.transport}
                  </span>
                </p>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {server.transport === "http"
                    ? server.url
                    : [server.command, ...server.args].join(" ")}
                </p>
                {Object.keys(server.headers).length ? (
                  <p className="truncate text-xs text-muted-foreground">
                    headers: {Object.keys(server.headers).join(", ")}
                  </p>
                ) : null}
                {Object.keys(server.env).length ? (
                  <p className="truncate text-xs text-muted-foreground">
                    env: {Object.keys(server.env).join(", ")}
                  </p>
                ) : null}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label={t("测试 {name} 的连接", { name: server.name })}
                  title={t("测试连接")}
                  disabled={
                    !currentId ||
                    toolsOff ||
                    statuses[server.name] === "checking"
                  }
                  onClick={() => void testConnection(server)}
                  className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  {statuses[server.name] === "checking"
                    ? t("测试中…")
                    : statuses[server.name] === "connected"
                      ? t("已连接")
                      : statuses[server.name] === "missing"
                        ? t("未连接")
                        : t("测试连接")}
                </button>
                <button
                  type="button"
                  aria-label={
                    enabled
                      ? t("停用 {name}", { name: server.name })
                      : t("启用 {name}", { name: server.name })
                  }
                  aria-pressed={enabled}
                  onClick={() => toggleEnabled(server)}
                  className={`rounded-md border px-2 py-0.5 text-xs ${
                    enabled
                      ? "border-primary/40 bg-primary/10 text-foreground"
                      : "border-border text-muted-foreground"
                  }`}
                >
                  {enabled ? t("已启用") : t("已停用")}
                </button>
                <button
                  type="button"
                  aria-label={t("编辑 {name}", { name: server.name })}
                  title={t("编辑")}
                  onClick={() => startEdit(server)}
                  className="rounded p-1 text-muted-foreground hover:text-foreground"
                >
                  <Pencil className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  aria-label={t("移除 {name}", { name: server.name })}
                  title={t("移除")}
                  onClick={() => remove(server.name)}
                  className="rounded p-1 text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
            );
          })
        )}
      </div>
    </div>
  );
}
