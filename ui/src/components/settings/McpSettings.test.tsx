import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { loadMcpServers, saveMcpServers, type McpServerConfig } from "../../mcp";
import { useAppStore } from "../../state/store";
import { McpSettings } from "./McpSettings";

const servers: McpServerConfig[] = [
  {
    name: "filesystem",
    transport: "stdio" as const,
    command: "npx",
    args: ["server-filesystem"],
    url: "",
    headers: {},
    env: {},
  },
  {
    name: "remote",
    transport: "http" as const,
    command: "",
    args: [],
    url: "https://mcp.example.com",
    headers: { Authorization: "Bearer token" },
    env: {},
  },
];

describe("McpSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    saveMcpServers(servers);
  });

  afterEach(cleanup);

  it("filters servers by name or address", () => {
    render(<McpSettings />);

    expect(screen.getAllByText(/filesystem/).length).toBeGreaterThan(0);
    expect(screen.getByText("2 个服务器")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("搜索 MCP 服务器"), {
      target: { value: "https://mcp" },
    });

    expect(screen.getAllByText(/remote/).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/filesystem/)).toHaveLength(0);
    expect(screen.getByText("1 个服务器")).toBeInTheDocument();
  });

  it("shows an empty state when nothing matches", () => {
    render(<McpSettings />);

    fireEvent.change(screen.getByLabelText("搜索 MCP 服务器"), {
      target: { value: "missing" },
    });

    expect(screen.getByText("没有匹配的 MCP 服务器")).toBeInTheDocument();
    expect(screen.getByText("0 个服务器")).toBeInTheDocument();
  });

  it("imports servers from mcpServers JSON", () => {
    render(<McpSettings />);

    fireEvent.click(screen.getByRole("button", { name: "导入" }));
    fireEvent.change(screen.getByLabelText("导入"), {
      target: {
        value: JSON.stringify({
          mcpServers: {
            browser: { command: "npx", args: ["server-browser"] },
          },
        }),
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    expect(screen.getAllByText(/browser/).length).toBeGreaterThan(0);
    expect(
      loadMcpServers().some((server) => server.name === "browser"),
    ).toBe(true);
    expect(
      screen.getByText("已添加，新建或重新打开会话后生效"),
    ).toBeInTheDocument();
  });

  it("exports a sanitized mcpServers config", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(<McpSettings />);

    fireEvent.click(screen.getByRole("button", { name: "导出" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(expect.any(String)),
    );
    const payload = JSON.parse(writeText.mock.calls[0][0] as string);
    expect(payload.mcpServers.filesystem).toEqual({
      command: "npx",
      args: ["server-filesystem"],
      env: {},
    });
    expect(payload.mcpServers.remote).toEqual({
      url: "https://mcp.example.com",
      headers: { Authorization: "" },
    });
    expect(writeText.mock.calls[0][0]).not.toContain("Bearer token");
    expect(await screen.findByText("已复制")).toBeInTheDocument();
  });

  it("rejects invalid import JSON", () => {
    render(<McpSettings />);

    fireEvent.click(screen.getByRole("button", { name: "导入" }));
    fireEvent.change(screen.getByLabelText("导入"), {
      target: { value: "{" },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    expect(
      screen.getByText("JSON 解析失败，请检查格式"),
    ).toBeInTheDocument();
  });

  it("disables a server and persists the flag", () => {
    render(<McpSettings />);

    fireEvent.click(
      screen.getByRole("button", { name: "停用 filesystem" }),
    );

    expect(
      screen.getByRole("button", { name: "启用 filesystem" }),
    ).toBeInTheDocument();
    expect(screen.getByText("已停用")).toBeInTheDocument();
    expect(
      loadMcpServers().find((server) => server.name === "filesystem")?.enabled,
    ).toBe(false);
  });
});

describe("McpSettings connection test", () => {
  beforeEach(() => {
    localStorage.clear();
    saveMcpServers(servers);
  });

  afterEach(cleanup);

  it("tests a server against the session tools", async () => {
    const listTools = vi.fn().mockResolvedValue([
      {
        name: "filesystem__read",
        description: "",
        parameters: [],
        inputSchema: {},
      },
    ]);
    useAppStore.setState({ currentId: "s1", listTools } as never);

    render(<McpSettings />);

    fireEvent.click(
      screen.getByRole("button", { name: "测试 filesystem 的连接" }),
    );

    await waitFor(() => expect(screen.getByText("已连接")).toBeInTheDocument());
    expect(listTools).toHaveBeenCalledWith("s1");

    fireEvent.click(
      screen.getByRole("button", { name: "测试 remote 的连接" }),
    );
    await waitFor(() => expect(screen.getByText("未连接")).toBeInTheDocument());
  });
});
