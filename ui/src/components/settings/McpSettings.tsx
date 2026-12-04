import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { useT } from "../../i18n";
import {
  loadMcpServers,
  parseArgs,
  parseEnv,
  saveMcpServers,
  type McpServerConfig,
  type McpTransport,
} from "../../mcp";

function formatRecord(record: Record<string, string>): string {
  return Object.entries(record)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

export function McpSettings() {
  const t = useT();
  const [servers, setServers] = useState<McpServerConfig[]>(loadMcpServers);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<McpTransport>("stdio");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState("");
  const [url, setUrl] = useState("");
  const [headers, setHeaders] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  function update(next: McpServerConfig[]) {
    setServers(next);
    saveMcpServers(next);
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
    setArgs(server.args.join(" "));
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
    update(servers.filter((server) => server.name !== serverName));
    if (editingName === serverName) cancelEdit();
    setMessage(t("已移除，新建或重新打开会话后生效"));
  }

  return (
    <div className="space-y-4 text-sm">
      <p className="text-xs text-muted-foreground">
        {t("MCP 服务器按会话启动，配置保存在本机；新建会话或重新打开会话后生效。")}
      </p>

      <div className="space-y-2 rounded-md border border-border p-3">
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
        ) : (
          servers.map((server) => (
            <div
              key={server.name}
              className="flex items-start justify-between gap-2 rounded-md border border-border p-3"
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
          ))
        )}
      </div>
    </div>
  );
}
