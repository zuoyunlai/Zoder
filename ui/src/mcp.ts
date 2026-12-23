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


// ---- P2 T026: host registry, grants, secret-reference builders ------------

export type McpWorkspaceOverride = { workspaceId: string; enabled: boolean };

export type McpRegistryEntry = {
  serverId: string;
  hostId: string;
  name: string;
  transport: McpTransport;
  command: string;
  args: string[];
  cwd: string;
  url: string;
  envNames: string[];
  headerNames: string[];
  workspaceOverrides: McpWorkspaceOverride[];
  status: "ok" | "needs-sign-in" | "command-not-found" | "unreachable" | "startup-error";
  oauth: boolean;
  source: "manual" | "imported" | "legacy";
};

export type McpRegistryFile = { version: number; entries: McpRegistryEntry[] };

export type McpGrant = {
  grantId: string;
  hostId: string;
  backendId: string;
  workspaceId?: string;
  serverId: string;
  trustedHash: string;
  credentialDelivery?: { hostId: string; scopes: string[] };
  state: "on" | "off";
};

export type McpGrantsFile = { version: number; grants: McpGrant[] };

/** Sparse workspace override: an explicit false hides the server there. */
export function entryAllowedInWorkspace(
  entry: McpRegistryEntry,
  workspaceId?: string,
): boolean {
  if (!workspaceId) return true;
  const override = entry.workspaceOverrides.find(
    (item) => item.workspaceId === workspaceId,
  );
  return override ? override.enabled : true;
}

export function entryGranted(
  entry: McpRegistryEntry,
  grants: McpGrantsFile,
  backendId: string,
  workspaceId?: string,
): boolean {
  if (!entryAllowedInWorkspace(entry, workspaceId)) return false;
  return grants.grants.some(
    (grant) =>
      grant.state === "on" &&
      grant.hostId === entry.hostId &&
      grant.backendId === backendId &&
      grant.serverId === entry.serverId &&
      (!grant.workspaceId || grant.workspaceId === workspaceId),
  );
}

/**
 * ACP `mcpServers` for one backend built from the host registry + grants.
 * Secret values never appear here: env/header values are `${secret:<name>}`
 * references resolved by the Rust bridge for the same host. OAuth entries get
 * no Authorization header here — the bridge injects the bearer token.
 */
export function toAcpMcpServersForGrant(
  registry: McpRegistryFile,
  grants: McpGrantsFile,
  hostId: string,
  backendId: string,
  workspaceId?: string,
): McpServer[] {
  return registry.entries
    .filter(
      (entry) =>
        entry.hostId === hostId &&
        entryGranted(entry, grants, backendId, workspaceId),
    )
    .map((entry) => {
      if (entry.transport === "http") {
        return {
          type: "http",
          name: entry.name,
          url: entry.url,
          headers: entry.headerNames.map((name) => ({
            name,
            value: `${"${secret:"}${name}}`,
          })),
        } as McpServer;
      }
      return {
        name: entry.name,
        command: entry.command,
        args: entry.args,
        env: entry.envNames.map((name) => ({
          name,
          value: `${"${secret:"}${name}}`,
        })),
      } as McpServer;
    });
}

/** Builds a registry entry draft from a legacy localStorage server. */
export function legacyMcpEntry(server: McpServerConfig): McpRegistryEntry {
  const base = server.name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const serverId = base || "mcp";
  return {
    serverId,
    hostId: "local",
    name: server.name,
    transport: server.transport,
    command: server.command,
    args: [...server.args],
    cwd: "",
    url: server.url,
    envNames: Object.keys(server.env),
    headerNames: Object.keys(server.headers),
    workspaceOverrides: [],
    status: "ok",
    oauth: false,
    source: "legacy",
  };
}

const migrationStorage = createVersionedStorage<{ migrated: boolean }>({
  key: "zoder.mcpMigration",
  version: 1,
  empty: () => ({ migrated: false }),
  parse: (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return undefined;
    }
    const migrated = (value as { migrated?: unknown }).migrated;
    return typeof migrated === "boolean" ? { migrated } : undefined;
  },
});

/**
 * One-time copy of the legacy localStorage MCP set into the local host
 * registry. The localStorage copy is kept as the rollback file; secret values
 * are written only to the credential manager via `mcp_secret_set`.
 */
export async function migrateLegacyMcpServers(
  call: (command: string, args?: Record<string, unknown>) => Promise<unknown>,
): Promise<{ migrated: number; skipped: number }> {
  if (migrationStorage.load().migrated) return { migrated: 0, skipped: 0 };
  const legacy = loadMcpServers();
  if (legacy.length === 0) {
    migrationStorage.save({ migrated: true });
    return { migrated: 0, skipped: 0 };
  }
  const registry = (await call("mcp_registry_list")) as McpRegistryFile;
  let migrated = 0;
  let skipped = 0;
  for (const server of legacy) {
    const entry = legacyMcpEntry(server);
    const existing = registry.entries.find(
      (item) =>
        item.hostId === entry.hostId &&
        (item.serverId === entry.serverId || item.name === entry.name),
    );
    if (existing) {
      skipped += 1;
      // The legacy server is already registered (possibly under another id or
      // by manual creation); the bundled grant is still made explicit and
      // revocable on the same grants page as every other backend.
      await call("mcp_grant_set", {
        hostId: existing.hostId,
        backendId: BUNDLED_BACKEND_ID,
        workspaceId: null,
        serverId: existing.serverId,
        credentialDelivery: null,
      });
      continue;
    }
    await call("mcp_registry_save", { entry });
    await call("mcp_grant_set", {
      hostId: entry.hostId,
      backendId: BUNDLED_BACKEND_ID,
      workspaceId: null,
      serverId: entry.serverId,
      credentialDelivery: null,
    });
    for (const [name, value] of Object.entries(server.env)) {
      if (value) {
        await call("mcp_secret_set", {
          hostId: entry.hostId,
          serverId: entry.serverId,
          field: `env.${name}`,
          value,
        });
      }
    }
    for (const [name, value] of Object.entries(server.headers)) {
      if (value) {
        await call("mcp_secret_set", {
          hostId: entry.hostId,
          serverId: entry.serverId,
          field: `header.${name}`,
          value,
        });
      }
    }
    migrated += 1;
  }
  migrationStorage.save({ migrated: true });
  return { migrated, skipped };
}

/**
 * Loads the host registry + grants, runs the one-time legacy migration, and
 * returns ACP `mcpServers` for one backend. The Rust bridge resolves the
 * `${secret:<name>}` references (and injects OAuth Authorization headers).
 */
export async function loadMcpServersForGrant(
  call: (command: string, args?: Record<string, unknown>) => Promise<unknown>,
  backendId: string,
  hostId = "local",
  workspaceId?: string,
): Promise<McpServer[]> {
  await migrateLegacyMcpServers(call);
  const [registry, grants] = await Promise.all([
    call("mcp_registry_list") as Promise<McpRegistryFile>,
    call("mcp_grants_list") as Promise<McpGrantsFile>,
  ]);
  return toAcpMcpServersForGrant(
    registry ?? { version: 1, entries: [] },
    grants ?? { version: 1, grants: [] },
    hostId,
    backendId,
    workspaceId,
  );
}

export interface McpImportCandidate {
  source: string;
  origin: string;
  serverId: string;
  name: string;
  transport: string;
  command: string;
  args: string[];
  cwd: string;
  url: string;
  envNames: string[];
  headerNames: string[];
  hasSecretValues: boolean;
  trusted: boolean;
}

export interface McpImportSummary {
  imported: number;
  backups: string[];
}

export interface McpOAuthStart {
  authUrl: string;
  redirectUri: string;
  state: string;
}

export interface McpOAuthStatus {
  signedIn: boolean;
  expiresAt?: number;
  needsReauth: boolean;
}
