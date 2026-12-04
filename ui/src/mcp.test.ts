import { beforeEach, describe, expect, it } from "vitest";
import {
  loadMcpServers,
  parseArgs,
  parseEnv,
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
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\work"],
        env: { DEBUG: "1" },
      },
    ]);

    expect(loadMcpServers()).toEqual([
      {
        name: "filesystem",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\work"],
        env: { DEBUG: "1" },
      },
    ]);

    localStorage.setItem(
      "rustcode.mcpServers",
      JSON.stringify([{ name: "" }, { name: "ok", command: "cmd", extra: true }]),
    );
    expect(loadMcpServers()).toEqual([
      { name: "ok", command: "cmd", args: [], env: {} },
    ]);
  });

  it("converts to ACP stdio servers", () => {
    expect(
      toAcpMcpServers([
        {
          name: "fs",
          command: "npx",
          args: ["-y", "server"],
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

  it("parses arguments and environment lines", () => {
    expect(parseArgs("  -y   server  ")).toEqual(["-y", "server"]);
    expect(parseEnv("A=1\n\nBAD\nB = two\n")).toEqual({ A: "1", B: "two" });
  });
});
