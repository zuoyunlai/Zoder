import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  legacyMcpEntry,
  loadMcpServersForGrant,
  migrateLegacyMcpServers,
  saveMcpServers,
  toAcpMcpServersForGrant,
  type McpGrantsFile,
  type McpRegistryEntry,
  type McpRegistryFile,
} from "./mcp";

const ENTRY: McpRegistryEntry = {
  serverId: "files",
  hostId: "local",
  name: "Files",
  transport: "stdio",
  command: "npx",
  args: ["-y", "server-filesystem"],
  cwd: "",
  url: "",
  envNames: ["API_KEY"],
  headerNames: [],
  workspaceOverrides: [{ workspaceId: "C:\\blocked", enabled: false }],
  status: "ok",
  oauth: false,
  source: "manual",
};
const REGISTRY: McpRegistryFile = { version: 1, entries: [ENTRY] };
const grants = (overrides: Partial<McpGrantsFile["grants"][number]> = {}): McpGrantsFile => ({
  version: 1,
  grants: [
    {
      grantId: "local.claude.files",
      hostId: "local",
      backendId: "claude",
      serverId: "files",
      trustedHash: "h",
      state: "on",
      ...overrides,
    },
  ],
});

describe("toAcpMcpServersForGrant (P2 T026)", () => {
  it("emits secret references only for granted entries on the same host", () => {
    const list = toAcpMcpServersForGrant(REGISTRY, grants(), "local", "claude");
    expect(list).toEqual([
      {
        name: "Files",
        command: "npx",
        args: ["-y", "server-filesystem"],
        env: [{ name: "API_KEY", value: "${secret:API_KEY}" }],
      },
    ]);
    // Never leak the secret into the ACP payload.
    expect(JSON.stringify(list)).not.toContain("real-secret");
    // Other backend / host / blocked workspace get nothing.
    expect(toAcpMcpServersForGrant(REGISTRY, grants(), "local", "codex")).toEqual([]);
    expect(toAcpMcpServersForGrant(REGISTRY, grants(), "remote", "claude")).toEqual([]);
    expect(
      toAcpMcpServersForGrant(REGISTRY, grants(), "local", "claude", "C:\\blocked"),
    ).toEqual([]);
  });

  it("omits oauth authorization from the UI payload (bridge injects it)", () => {
    const oauthRegistry = {
      version: 1,
      entries: [
        { ...ENTRY, transport: "http" as const, url: "https://mcp.example", envNames: [], headerNames: ["X-Key"], oauth: true },
      ],
    };
    const list = toAcpMcpServersForGrant(oauthRegistry, grants(), "local", "claude");
    expect(list).toEqual([
      {
        type: "http",
        name: "Files",
        url: "https://mcp.example",
        headers: [{ name: "X-Key", value: "${secret:X-Key}" }],
      },
    ]);
  });
});

describe("legacy MCP migration (P2 T026)", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("copies legacy servers once and keeps the localStorage rollback copy", async () => {
    saveMcpServers([
      {
        name: "Files Server",
        transport: "stdio",
        command: "npx",
        args: ["-y", "srv"],
        url: "",
        headers: {},
        env: { API_KEY: "secret-value" },
      },
    ]);
    const call = vi.fn(async (command: string) => {
      if (command === "mcp_registry_list") return { version: 1, entries: [] };
      return { version: 1, entries: [] };
    });
    const result = await migrateLegacyMcpServers(call);
    expect(result).toEqual({ migrated: 1, skipped: 0 });
    expect(call).toHaveBeenCalledWith("mcp_registry_save", {
      entry: expect.objectContaining({
        serverId: "files-server",
        hostId: "local",
        source: "legacy",
        envNames: ["API_KEY"],
      }),
    });
    expect(call).toHaveBeenCalledWith("mcp_secret_set", {
      hostId: "local",
      serverId: "files-server",
      field: "env.API_KEY",
      value: "secret-value",
    });
    // Second run is a no-op; localStorage is untouched for rollback.
    const again = await migrateLegacyMcpServers(call);
    expect(again).toEqual({ migrated: 0, skipped: 0 });
    const rollback = JSON.parse(localStorage.getItem("zoder.mcpServers") ?? "{}");
    expect(rollback.value).toHaveLength(1);
  });

  it("derives a valid server id from a free-form name", () => {
    expect(legacyMcpEntry({ name: "My MCP!", transport: "http", command: "", args: [], url: "https://x", headers: {}, env: {} }).serverId).toBe("my-mcp");
  });

  it("migrates legacy servers with a bundled grant and resolves only granted entries", async () => {
    localStorage.clear();
    saveMcpServers([
      {
        name: "Files",
        transport: "stdio",
        command: "npx",
        args: ["-y", "srv"],
        url: "",
        headers: {},
        env: { API_KEY: "secret-value" },
      },
    ]);
    let registry = { version: 1, entries: [] as unknown[] };
    let grants = { version: 1, grants: [] as unknown[] };
    const call = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      if (command === "mcp_registry_list") return registry;
      if (command === "mcp_grants_list") return grants;
      if (command === "mcp_registry_save") {
        registry = { version: 1, entries: [args?.entry] };
        return registry;
      }
      if (command === "mcp_grant_set") {
        grants = {
          version: 1,
          grants: [
            {
              grantId: "local.bundled.files",
              hostId: "local",
              backendId: "bundled",
              serverId: "files",
              trustedHash: "h",
              state: "on",
            },
          ],
        };
        return grants;
      }
      return null;
    });

    const bundled = await loadMcpServersForGrant(call, "bundled", "local");
    expect(call).toHaveBeenCalledWith("mcp_grant_set", {
      hostId: "local",
      backendId: "bundled",
      workspaceId: null,
      serverId: "files",
      credentialDelivery: null,
    });
    expect(bundled).toHaveLength(1);
    expect(bundled[0]).toMatchObject({
      name: "Files",
      command: "npx",
      env: [{ name: "API_KEY", value: "${secret:API_KEY}" }],
    });
    // Ungranted backends receive nothing from the registry.
    const external = await loadMcpServersForGrant(call, "codex", "local");
    expect(external).toEqual([]);
  });

  it("grants bundled when the legacy server already exists under another id", async () => {
    saveMcpServers([
      {
        name: "Files",
        transport: "stdio",
        command: "npx",
        args: ["-y", "srv"],
        url: "",
        headers: {},
        env: {},
      },
    ]);
    const calls: Array<[string, unknown]> = [];
    const call = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      calls.push([command, args]);
      if (command === "mcp_registry_list") {
        return {
          version: 1,
          entries: [
            {
              ...ENTRY,
              serverId: "existing-files",
              name: "Files",
              source: "manual",
            },
          ],
        };
      }
      return null;
    });

    const result = await migrateLegacyMcpServers(call);

    expect(result).toEqual({ migrated: 0, skipped: 1 });
    expect(calls.some(([command]) => command === "mcp_registry_save")).toBe(false);
    expect(calls).toContainEqual([
      "mcp_grant_set",
      {
        hostId: "local",
        backendId: "bundled",
        workspaceId: null,
        serverId: "existing-files",
        credentialDelivery: null,
      },
    ]);
  });
});
