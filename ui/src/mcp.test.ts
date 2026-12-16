import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatArgs,
  loadMcpServers,
  parseArgs,
  parseEnv,
  parseMcpConfig,
  saveMcpServers,
  toAcpMcpServers,
  toAcpMcpServersForBackend,
  type McpServerConfig,
} from "./mcp";

describe("mcp settings", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("round-trips servers and drops malformed entries", () => {
    saveMcpServers([
      {
        name: "filesystem",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\work"],
        url: "",
        headers: {},
        env: { DEBUG: "1" },
      },
    ]);

    expect(loadMcpServers()).toEqual([
      {
        name: "filesystem",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\work"],
        url: "",
        headers: {},
        env: { DEBUG: "1" },
      },
    ]);

    localStorage.setItem(
      "zoder.mcpServers",
      JSON.stringify([
        { name: "" },
        { name: "ok", command: "cmd", extra: true },
        { name: "bad-http", transport: "http" },
      ]),
    );
    expect(loadMcpServers()).toEqual([
      {
        name: "ok",
        transport: "stdio",
        command: "cmd",
        args: [],
        url: "",
        headers: {},
        env: {},
      },
    ]);
  });

  it("converts to ACP stdio servers", () => {
    expect(
      toAcpMcpServers([
        {
          name: "fs",
          transport: "stdio",
          command: "npx",
          args: ["-y", "server"],
          url: "",
          headers: {},
          env: { A: "1", B: "2" },
        },
      ]),
    ).toEqual([
      {
        name: "fs",
        command: "npx",
        args: ["-y", "server"],
        env: [
          { name: "A", value: "1" },
          { name: "B", value: "2" },
        ],
      },
    ]);
  });

  it("converts to ACP http servers", () => {
    expect(
      toAcpMcpServers([
        {
          name: "remote",
          transport: "http",
          command: "",
          args: [],
          url: "https://example.com/mcp",
          headers: { Authorization: "Bearer token" },
          env: {},
        },
      ]),
    ).toEqual([
      {
        type: "http",
        name: "remote",
        url: "https://example.com/mcp",
        headers: [{ name: "Authorization", value: "Bearer token" }],
      },
    ]);
  });

  it("keeps disabled servers out of the ACP configuration", () => {
    const servers = [
      {
        name: "off",
        transport: "stdio" as const,
        command: "npx",
        args: [],
        url: "",
        headers: {},
        env: {},
        enabled: false,
      },
      {
        name: "on",
        transport: "stdio" as const,
        command: "npx",
        args: [],
        url: "",
        headers: {},
        env: {},
        enabled: true,
      },
    ];

    expect(toAcpMcpServers(servers).map((server) => server.name)).toEqual([
      "on",
    ]);
  });

  it("persists a disabled flag", () => {
    saveMcpServers([
      {
        name: "off",
        transport: "stdio",
        command: "npx",
        args: [],
        url: "",
        headers: {},
        env: {},
        enabled: false,
      },
    ]);

    expect(loadMcpServers()[0].enabled).toBe(false);
  });

  it("parses mcpServers JSON", () => {
    const parsed = parseMcpConfig(
      JSON.stringify({
        mcpServers: {
          fs: { command: "npx", args: ["-y", "server"], env: { A: "1" } },
          remote: {
            url: "https://example.com/mcp",
            headers: { Authorization: "Bearer token" },
          },
        },
      }),
    );

    expect(parsed).toEqual([
      {
        name: "fs",
        transport: "stdio",
        command: "npx",
        args: ["-y", "server"],
        url: "",
        headers: {},
        env: { A: "1" },
      },
      {
        name: "remote",
        transport: "http",
        command: "",
        args: [],
        url: "https://example.com/mcp",
        headers: { Authorization: "Bearer token" },
        env: {},
      },
    ]);
  });

  it("rejects malformed MCP JSON", () => {
    expect(parseMcpConfig("{")).toBeNull();
    expect(parseMcpConfig("[]")).toBeNull();
    expect(parseMcpConfig('{"mcpServers": {"bad": 1}}')).toEqual([]);
  });

  it("parses arguments and environment lines", () => {
    expect(parseArgs("  -y   server  ")).toEqual(["-y", "server"]);
    expect(parseEnv("A=1\n\nBAD\nB = two\n")).toEqual({ A: "1", B: "two" });
  });

  it("round-trips arguments that contain spaces", () => {
    const args = ["--root", "C:\\Program Files\\tool", "--say", 'a "quote"'];
    const line = formatArgs(args);

    expect(parseArgs(line)).toEqual(args);
    expect(line).toContain('"C:\\Program Files\\tool"');
  });
});

describe("per-backend MCP configuration (FR-017 / AC-018)", () => {
  const LOCAL_SERVERS: McpServerConfig[] = [
    {
      name: "filesystem",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\work"],
      url: "",
      headers: {},
      env: { GITHUB_TOKEN: "local-secret" },
    },
    {
      name: "remote",
      transport: "http",
      command: "",
      args: [],
      url: "https://mcp.example.com/acp",
      headers: { Authorization: "Bearer local-secret" },
      env: {},
    },
  ];

  beforeEach(() => {
    localStorage.clear();
  });

  it("bundled backend keeps the local servers it has today", () => {
    expect(toAcpMcpServersForBackend("bundled", LOCAL_SERVERS)).toEqual(
      toAcpMcpServers(LOCAL_SERVERS),
    );
    expect(
      toAcpMcpServersForBackend("bundled", LOCAL_SERVERS).map(
        (server) => server.name,
      ),
    ).toEqual(["filesystem", "remote"]);
  });

  it("external backend gets the empty list", () => {
    expect(toAcpMcpServersForBackend("ext-stdio-1", LOCAL_SERVERS)).toEqual([]);
    expect(toAcpMcpServersForBackend("ext-ssh-1", LOCAL_SERVERS)).toEqual([]);
  });

  it("leaks no command, env, argument, header or URL to an external backend", () => {
    const payload = toAcpMcpServersForBackend("ext-ssh-1", LOCAL_SERVERS);
    const wire = JSON.stringify(payload);

    expect(wire).not.toContain("npx");
    expect(wire).not.toContain("local-secret");
    expect(wire).not.toContain("GITHUB_TOKEN");
    expect(wire).not.toContain("Authorization");
    expect(wire).not.toContain("server-filesystem");
    expect(wire).not.toContain("mcp.example.com");
    expect(payload).toEqual([]);
  });

  it("reads the stored servers only for the bundled backend", () => {
    saveMcpServers(LOCAL_SERVERS);
    const getItem = vi.spyOn(Storage.prototype, "getItem");

    try {
      expect(
        toAcpMcpServersForBackend("bundled").map((server) => server.name),
      ).toEqual(["filesystem", "remote"]);
      expect(getItem).toHaveBeenCalled();

      getItem.mockClear();
      expect(toAcpMcpServersForBackend("ext-stdio-1")).toEqual([]);
      expect(getItem).not.toHaveBeenCalled();
    } finally {
      getItem.mockRestore();
    }
  });

  it("treats a missing backend id as external rather than leaking", () => {
    expect(toAcpMcpServersForBackend("", LOCAL_SERVERS)).toEqual([]);
    expect(toAcpMcpServersForBackend("bundled-copy", LOCAL_SERVERS)).toEqual([]);
  });
});
