import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invoke(...args),
}));

import { SettingsDialog } from "./SettingsDialog";

describe("SettingsDialog provider keys", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation((command: string, args?: { provider?: string }) => {
      if (command === "has_provider_key") {
        return Promise.resolve(args?.provider === "deepseek");
      }
      if (command === "list_provider_models") {
        return Promise.resolve([]);
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(cleanup);

  it("shows configured state and saves the selected provider's key", async () => {
    render(<SettingsDialog open onClose={() => {}} />);

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("has_provider_key", {
        provider: "deepseek",
      }),
    );
    expect(await screen.findByText(/已配置/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Provider"), {
      target: { value: "qwen" },
    });
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("has_provider_key", {
        provider: "qwen",
      }),
    );

    fireEvent.change(screen.getByLabelText("API Key"), {
      target: { value: "sk-qwen" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("set_provider_key", {
        provider: "qwen",
        key: "sk-qwen",
      }),
    );
    expect(screen.getByLabelText("API Key")).toHaveValue("");
  });

  it("clears a configured provider key", async () => {
    render(<SettingsDialog open onClose={() => {}} />);

    const clear = await screen.findByRole("button", {
      name: "清除 DeepSeek 的 Key",
    });
    fireEvent.click(clear);

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("clear_provider_key", {
        provider: "deepseek",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText("已配置")).not.toBeInTheDocument(),
    );
  });

  it("switches between settings sections", async () => {
    render(<SettingsDialog open onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "模型" }));
    expect(screen.getByText("模型列表")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "去配置 API Key" }));
    expect(screen.getByLabelText("API Key")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "MCP 服务器" }));
    expect(
      screen.getByText("还没有配置 MCP 服务器。"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "主题" }));
    expect(screen.getByLabelText("主题 JSON")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "远程配对" }));
    expect(
      screen.getByRole("button", { name: "开始局域网配对" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关于" }));
    expect(screen.getByText(/数据目录/)).toBeInTheDocument();
  });

  it("adds and removes an MCP server", async () => {
    render(<SettingsDialog open onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 服务器" }));

    fireEvent.change(screen.getByPlaceholderText("filesystem"), {
      target: { value: "fs" },
    });
    fireEvent.change(screen.getByPlaceholderText("npx"), {
      target: { value: "npx" },
    });
    fireEvent.change(
      screen.getByPlaceholderText(
        "-y @modelcontextprotocol/server-filesystem C:\\work",
      ),
      { target: { value: "-y server C:\\work" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    expect(await screen.findByText(/^fs/)).toBeInTheDocument();
    expect(screen.getByText("npx -y server C:\\work")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "移除 fs" }));
    expect(screen.queryByText(/^fs/)).not.toBeInTheDocument();
    expect(
      screen.getByText("还没有配置 MCP 服务器。"),
    ).toBeInTheDocument();
  });

  it("adds an http MCP server", async () => {
    render(<SettingsDialog open onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 服务器" }));

    fireEvent.change(screen.getByPlaceholderText("filesystem"), {
      target: { value: "remote" },
    });
    fireEvent.change(screen.getByLabelText("传输方式"), {
      target: { value: "http" },
    });
    fireEvent.change(
      screen.getByPlaceholderText("https://example.com/mcp"),
      { target: { value: "https://example.com/mcp" } },
    );
    fireEvent.change(
      screen.getByLabelText("请求头（每行 KEY=VALUE）"),
      { target: { value: "Authorization=Bearer token" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    expect(
      await screen.findByText("https://example.com/mcp"),
    ).toBeInTheDocument();
    expect(screen.getByText(/headers: Authorization/)).toBeInTheDocument();
  });
});
