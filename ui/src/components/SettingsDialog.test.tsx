import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent,  screen, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invoke(...args),
}));

import { SettingsDialog } from "./SettingsDialog";
import { setUpdateChannel } from "../preferences";
import { setFeatureEnabled } from "../features";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";
import type { ShortcutCommand } from "../shortcuts/types";

import { renderWithShortcuts as render } from "../test-utils";

describe("SettingsDialog", () => {
  beforeEach(() => {
    window.localStorage.removeItem("zoder.settingsSection");
    window.localStorage.removeItem("zoder.updateChannel");
    setUpdateChannel("stable");
    setFeatureEnabled("ExternalBackend", false);
    invoke.mockReset();
    invoke.mockImplementation((command: string) => {
      if (command === "list_model_providers") {
        return Promise.resolve([]);
      }
      if (command === "check_update") {
        return Promise.resolve({
          version: "0.9.0",
          currentVersion: "0.1.0",
          body: "更新内容",
        });
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(cleanup);

  it("opens on the model providers section", async () => {
    render(<SettingsDialog open onClose={() => {}} />);

    expect(await screen.findByText("模型供应商")).toBeInTheDocument();
  });

  it("opens the keyboard shortcuts section", async () => {
    render(<SettingsDialog open onClose={() => {}} />);

    fireEvent.click(await screen.findByRole("button", { name: "快捷键" }));

    expect(screen.getByLabelText("搜索快捷键")).toBeInTheDocument();
    expect(screen.getByText("新建会话")).toBeInTheDocument();
  });

  it("switches between settings sections", async () => {
    render(<SettingsDialog open onClose={() => {}} />);

    expect(await screen.findByText("模型供应商")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "聊天" }));
    expect(screen.getByText("默认模式")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Agent" }));
    expect(await screen.findByText("Agent 循环")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "工具权限" }));
    expect(
      await screen.findByText("选择一个会话后可配置工具权限"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "提示词" }));
    expect(await screen.findByText(/自定义提示词/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "MCP 服务器" }));
    expect(
      screen.getByText("还没有配置 MCP 服务器。"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Hooks" }));
    expect(
      await screen.findByText("当前工作区没有检测到 Claude hooks。"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "主题" }));
    expect(screen.getByLabelText("主题 JSON")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "远程配对" }));
    expect(
      screen.getByRole("button", { name: "开始局域网配对" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关于" }));
    expect(screen.getAllByText(/数据目录/).length).toBeGreaterThan(0);
  });

  it("takes focus when it opens", () => {
    render(<SettingsDialog open onClose={() => {}} />);

    // The shared dialog scope relies on focus staying inside the dialog (FR-003).
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
  });

  it("closes on Escape", () => {
    const onClose = vi.fn();
    render(<SettingsDialog open onClose={onClose} />);

    expect(
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
    ).toBe(false);
    expect(onClose).toHaveBeenCalled();
  });

  it("leaves the global Escape command alone once it consumes the key", () => {
    const run = vi.fn();
    const stop: ShortcutCommand = {
      id: "session.stop",
      scope: "global",
      defaultBindings: [{ key: "Escape" }],
      labelKey: "停止生成",
      categoryKey: "会话",
      run,
    };
    render(
      <ShortcutProvider commands={[stop]}>
        <SettingsDialog open onClose={() => {}} />
      </ShortcutProvider>,
    );

    expect(
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
    ).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("restores focus to the opener when it closes", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "open settings";
    document.body.appendChild(trigger);
    trigger.focus();

    const view = render(<SettingsDialog open onClose={() => {}} />);
    expect(screen.getByRole("dialog")).toHaveFocus();

    view.rerender(<SettingsDialog open={false} onClose={() => {}} />);
    expect(trigger).toHaveFocus();
    trigger.remove();
  });

  it("restores the last opened section", () => {
    const view = render(<SettingsDialog open onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "主题" }));
    expect(screen.getByLabelText("主题 JSON")).toBeInTheDocument();

    view.rerender(<SettingsDialog open={false} onClose={() => {}} />);
    view.rerender(<SettingsDialog open onClose={() => {}} />);

    expect(screen.getByLabelText("主题 JSON")).toBeInTheDocument();
  });

  it("filters settings sections by search", async () => {
    render(<SettingsDialog open onClose={() => {}} />);

    const search = screen.getByLabelText("搜索设置");
    fireEvent.change(search, { target: { value: "主题" } });

    expect(screen.getByRole("button", { name: "主题" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "MCP 服务器" }),
    ).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "不存在的分类" } });
    expect(screen.getByText("没有匹配的设置")).toBeInTheDocument();
  });

  it("matches settings sections by keyword", () => {
    render(<SettingsDialog open onClose={() => {}} />);
    const search = screen.getByLabelText("搜索设置");

    fireEvent.change(search, { target: { value: "上下文" } });
    expect(screen.getByRole("button", { name: "Agent" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "扩展" }),
    ).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "供应商" } });
    expect(screen.getByRole("button", { name: "模型" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Agent" }),
    ).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "配色" } });
    expect(screen.getByRole("button", { name: "主题" })).toBeInTheDocument();
  });

  it("shows diagnostics paths from the backend", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "app_diagnostics") {
        return {
          version: "0.1.0",
          platform: "windows x86_64",
          dataDir: "C:\Data",
          gooseHome: "C:\Goose",
          sidecarLog: "C:\Log",
          sshExecutable: "C:\\Windows\\System32\\OpenSSH\\ssh.exe",
        };
      }
      return undefined;
    });
    render(<SettingsDialog open onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "关于" }));

    expect(await screen.findByText("C:\Data")).toBeInTheDocument();
    expect(screen.getByText("C:\Goose")).toBeInTheDocument();
    expect(
      screen.getByText("C:\\Windows\\System32\\OpenSSH\\ssh.exe"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "后端目录" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "打开数据目录" }),
    ).toBeEnabled();
  });

  it("includes the resolved SSH executable when copying diagnostics", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    invoke.mockImplementation(async (command: string) => {
      if (command === "app_diagnostics") {
        return {
          version: "0.1.0",
          platform: "windows x86_64",
          dataDir: "C:\\Data",
          gooseHome: "C:\\Goose",
          sidecarLog: "C:\\Log",
          sshExecutable: "C:\\Windows\\System32\\OpenSSH\\ssh.exe",
        };
      }
      return undefined;
    });
    render(<SettingsDialog open onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "关于" }));
    const copy = await screen.findByRole("button", { name: "复制诊断信息" });
    expect(copy).toBeEnabled();
    fireEvent.click(copy);

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        [
          "Zoder 0.1.0 (windows x86_64)",
          "数据目录: C:\\Data",
          "后端目录: C:\\Goose",
          "后端日志: C:\\Log",
          "SSH 可执行文件: C:\\Windows\\System32\\OpenSSH\\ssh.exe",
        ].join("\n"),
      ),
    );
  });

  it("copies the app version", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(<SettingsDialog open onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "关于" }));
    fireEvent.click(screen.getByRole("button", { name: "复制" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("Zoder 0.1.0"),
    );
  });

  it("checks for a newer release from the about section", async () => {
    render(<SettingsDialog open onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "关于" }));
    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));

    expect(await screen.findByText("发现新版本 0.9.0")).toBeInTheDocument();
    expect(screen.getByText("更新说明")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下载并安装" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "查看并下载" })).toHaveAttribute(
      "href",
      "https://github.com/zuoyunlai/Zoder/releases/latest",
    );
  });

  it("checks the selected update channel", async () => {
    render(<SettingsDialog open onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "关于" }));
    fireEvent.change(screen.getByLabelText("更新通道"), {
      target: { value: "preview" },
    });
    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("check_update", {
        channel: "preview",
      }),
    );
  });

  it("shows preview update errors without reporting the stable feed", async () => {
    const fetcher = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ tag_name: "v0.3.1" }),
    }));
    vi.stubGlobal("fetch", fetcher);
    invoke.mockImplementation((command: string) => {
      if (command === "list_model_providers") return Promise.resolve([]);
      if (command === "check_update") {
        return Promise.reject(new Error("preview manifest missing"));
      }
      return Promise.resolve(undefined);
    });
    render(<SettingsDialog open onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "关于" }));
    fireEvent.change(screen.getByLabelText("更新通道"), {
      target: { value: "preview" },
    });
    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "preview manifest missing",
    );
    expect(screen.queryByText(/已是最新版本/)).not.toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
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

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "移除 fs" }));
    confirm.mockRestore();
    expect(screen.queryByText(/^fs/)).not.toBeInTheDocument();
    expect(
      screen.getByText("还没有配置 MCP 服务器。"),
    ).toBeInTheDocument();
  });

  it("edits an MCP server", async () => {
    render(<SettingsDialog open onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 服务器" }));

    fireEvent.change(screen.getByPlaceholderText("filesystem"), {
      target: { value: "fs" },
    });
    fireEvent.change(screen.getByPlaceholderText("npx"), {
      target: { value: "npx" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    fireEvent.click(await screen.findByRole("button", { name: "编辑 fs" }));
    expect(screen.getByText("正在编辑：fs")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("npx"), {
      target: { value: "uvx" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    expect(await screen.findByText("uvx")).toBeInTheDocument();
    expect(screen.queryByText("正在编辑：fs")).not.toBeInTheDocument();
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

  it("hides the backend section while the external backend flag is off", () => {
    render(<SettingsDialog open onClose={() => {}} />);

    expect(
      screen.queryByRole("button", { name: "后端" }),
    ).not.toBeInTheDocument();
  });

  it("shows the backend section when the external backend flag is on", async () => {
    setFeatureEnabled("ExternalBackend", true);
    invoke.mockImplementation((command: string) => {
      if (command === "backend_list") {
        return Promise.resolve({ version: 1, activeId: "bundled", profiles: [] });
      }
      return Promise.resolve(undefined);
    });

    render(<SettingsDialog open onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "后端" }));

    expect(await screen.findByText("goose（内置）")).toBeInTheDocument();
    expect(screen.getAllByText("活动中")).toHaveLength(1);
    setFeatureEnabled("ExternalBackend", false);
  });
});
