import type { McpServer } from "@agentclientprotocol/sdk";
import { createVersionedStorage } from "./settings/schema";
import { BUNDLED_BACKEND_ID } from "./workspace";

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

function parseMcpServers(value: unknown): McpServerConfig[] | undefined {
  if (!Array.isArray(value)) return undefined;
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
}

const storage = createVersionedStorage({
  key: STORAGE_KEY,
  version: 1,
  empty: () => [],
  parse: parseMcpServers,
});

export function loadMcpServers(): McpServerConfig[] {
  return storage.load();
}

export function saveMcpServers(servers: McpServerConfig[]): void {
  storage.save(servers);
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

/**
 * MCP configuration handed to `session/new`/`session/load`. Only the bundled
 * backend inherits the user's local set; an external or remote backend gets the
 * empty list until the user explicitly confirms entries for that backend, so no
 * local command, `env`, HTTP header or path can leak off-machine (FR-017/AC-018).
 */
export function toAcpMcpServersForBackend(
  backendId: string,
  servers?: McpServerConfig[],
): McpServer[] {
  // Read storage only on the bundled path: an external backend must not even
  // touch the local set, not merely discard it.
  if (backendId !== BUNDLED_BACKEND_ID) return [];
  return toAcpMcpServers(servers ?? loadMcpServers());
}

export function parseArgs(value: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let hasCurrent = false;
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (quote) {
      if (char === "\\" && value[index + 1] === quote) {
        current += quote;
        index += 1;
        continue;
      }
      if (char === quote) {
        quote = null;
        continue;
      }
      current += char;
      hasCurrent = true;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      hasCurrent = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (hasCurrent) {
        tokens.push(current);
        current = "";
        hasCurrent = false;
      }
      continue;
    }
    current += char;
    hasCurrent = true;
  }
  if (hasCurrent) tokens.push(current);
  return tokens;
}

export function formatArgs(args: string[]): string {
  return args
    .map((arg) =>
      /[\s"']/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg,
    )
    .join(" ");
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
