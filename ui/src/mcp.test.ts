import { beforeEach, describe, expect, it } from "vitest";
import {
  formatArgs,
  loadMcpServers,
  parseArgs,
  parseEnv,
  parseMcpConfig,
  saveMcpServers,
  toAcpMcpServers,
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
