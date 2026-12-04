import { useState } from "react";
import { Trash2 } from "lucide-react";
import {
  loadMcpServers,
  parseArgs,
  parseEnv,
  saveMcpServers,
  type McpServerConfig,
  type McpTransport,
} from "../../mcp";

export function McpSettings() {
  const [servers, setServers] = useState<McpServerConfig[]>(loadMcpServers);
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
    setCommand("");
    setArgs("");
    setEnv("");
    setUrl("");
    setHeaders("");
  }

  function add() {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setMessage("名称不能为空");
      return;
    }
    if (servers.some((server) => server.name === trimmedName)) {
      setMessage("已存在同名 MCP 服务器");
      return;
    }

    if (transport === "http") {
      const trimmedUrl = url.trim();
      if (!trimmedUrl) {
        setMessage("HTTP 地址不能为空");
        return;
      }
      update([
        ...servers,
        {
          name: trimmedName,
          transport: "http",
          command: "",
          args: [],
          url: trimmedUrl,
          headers: parseEnv(headers),
          env: {},
        },
      ]);
    } else {
      const trimmedCommand = command.trim();
      if (!trimmedCommand) {
        setMessage("命令不能为空");
        return;
      }
      update([
        ...servers,
        {
          name: trimmedName,
          transport: "stdio",
          command: trimmedCommand,
          args: parseArgs(args),
          url: "",
          headers: {},
          env: parseEnv(env),
        },
      ]);
    }

    reset();
    setMessage("已添加，新建或重新打开会话后生效");
  }

  function remove(serverName: string) {
    update(servers.filter((server) => server.name !== serverName));
    setMessage("已移除，新建或重新打开会话后生效");
  }

  return (
    <div className="space-y-4 text-sm">
      <p className="text-xs text-muted-foreground">
        MCP 服务器按会话启动，配置保存在本机；新建会话或重新打开会话后生效。
      </p>

      <div className="space-y-2 rounded-md border border-border p-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs text-muted-foreground">名称</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="filesystem"
              className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-xs text-muted-foreground">传输方式</span>
            <select
              aria-label="传输方式"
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
              <span className="text-xs text-muted-foreground">HTTP 地址</span>
              <input
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://example.com/mcp"
                className="mt-1 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
              />
            </label>
            <label className="block">
              <span className="text-xs text-muted-foreground">
                请求头（每行 KEY=VALUE）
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
              <span className="text-xs text-muted-foreground">命令</span>
              <input
                value={command}
                onChange={(event) => setCommand(event.target.value)}
                placeholder="npx"
                className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
              />
            </label>
            <label className="block">
              <span className="text-xs text-muted-foreground">
                参数（空格分隔）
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
                环境变量（每行 KEY=VALUE）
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

        <button
          type="button"
          onClick={add}
          className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
        >
          添加
        </button>
        {message ? (
          <p className="text-xs text-muted-foreground">{message}</p>
        ) : null}
      </div>

      <div className="space-y-1">
        {servers.length === 0 ? (
          <p className="text-xs text-muted-foreground">还没有配置 MCP 服务器。</p>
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
              <button
                type="button"
                aria-label={`移除 ${server.name}`}
                title="移除"
                onClick={() => remove(server.name)}
                className="rounded p-1 text-muted-foreground hover:text-destructive"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
