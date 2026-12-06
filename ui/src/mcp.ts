import type { McpServer } from "@agentclientprotocol/sdk";

export type McpTransport = "stdio" | "http";

export interface McpServerConfig {
  name: string;
  transport: McpTransport;
  command: string;
  args: string[];
  url: string;
  headers: Record<string, string>;
  env: Record<string, string>;
  enabled?: boolean;
}

const STORAGE_KEY = "zoder.mcpServers";

function record(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

export function loadMcpServers(): McpServerConfig[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const server = item as Partial<McpServerConfig>;
      const transport = server.transport === "http" ? "http" : "stdio";
      if (typeof server.name !== "string") return [];
      if (transport === "http") {
        if (typeof server.url !== "string" || !server.url) return [];
      } else if (typeof server.command !== "string" || !server.command) {
        return [];
      }
      const config: McpServerConfig = {
        name: server.name,
        transport,
        command: typeof server.command === "string" ? server.command : "",
        args: Array.isArray(server.args)
          ? server.args.filter((arg): arg is string => typeof arg === "string")
          : [],
        url: typeof server.url === "string" ? server.url : "",
        headers: record(server.headers),
        env: record(server.env),
      };
      if (server.enabled === false) config.enabled = false;
      return [config];
    });
  } catch {
    return [];
  }
}

export function saveMcpServers(servers: McpServerConfig[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(servers));
  } catch {
    // Storage may be unavailable; the current session still gets the servers.
  }
}

export function toAcpMcpServers(servers: McpServerConfig[]): McpServer[] {
  return servers
    .filter((server) => server.enabled !== false)
    .map((server) => {
    if (server.transport === "http") {
      return {
        type: "http",
        name: server.name,
        url: server.url,
        headers: Object.entries(server.headers).map(([name, value]) => ({
          name,
          value,
        })),
      } as McpServer;
    }
    return {
      name: server.name,
      command: server.command,
      args: server.args,
      env: Object.entries(server.env).map(([name, value]) => ({ name, value })),
    } as McpServer;
  });
}

export function parseArgs(value: string): string[] {
  return value.split(/\s+/).filter(Boolean);
}

export function parseMcpConfig(raw: string): McpServerConfig[] | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const container =
    (value as Record<string, unknown>).mcpServers ?? value;
  if (!container || typeof container !== "object" || Array.isArray(container)) {
    return null;
  }

  const servers: McpServerConfig[] = [];
  for (const [name, item] of Object.entries(
    container as Record<string, unknown>,
  )) {
    if (!name || !item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const config = item as Record<string, unknown>;
    if (typeof config.url === "string" && config.url) {
      servers.push({
        name,
        transport: "http",
        command: "",
        args: [],
        url: config.url,
        headers: record(config.headers),
        env: {},
      });
    } else if (typeof config.command === "string" && config.command) {
      servers.push({
        name,
        transport: "stdio",
        command: config.command,
        args: Array.isArray(config.args)
          ? config.args.filter(
              (arg): arg is string => typeof arg === "string",
            )
          : [],
        url: "",
        headers: {},
        env: record(config.env),
      });
    }
  }
  return servers;
}

export function parseEnv(value: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of value.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    env[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
  }
  return env;
}
