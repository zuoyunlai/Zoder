import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { storeState, invokeMock } = vi.hoisted(() => ({
  storeState: {
    listExtensions: vi.fn(),
    setExtensionEnabled: vi.fn(),
    addExtension: vi.fn(),
    removeExtension: vi.fn(),
  },
  invokeMock: vi.fn(),
}));

vi.mock("../../state/store", () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { ExtensionSettings } from "./ExtensionSettings";

const developer = {
  extension: {
    type: "platform",
    name: "developer",
    display_name: "Developer",
    description: "Write and edit files",
    bundled: true,
  },
  enabled: true,
  configKey: "developer",
};

const todo = {
  extension: {
    type: "platform",
    name: "todo",
    display_name: "Todo",
    description: "Track a todo list",
    bundled: true,
  },
  enabled: false,
  configKey: "todo",
};

const chatRecall = {
  extension: {
    type: "platform",
    name: "chatrecall",
    display_name: "Chat Recall",
    description: "Search past conversations",
    bundled: true,
  },
  enabled: false,
  configKey: "chatrecall",
};

const filesystem = {
  extension: {
    type: "mcp",
    server: { name: "fs" },
    description: "Filesystem access",
    bundled: false,
  },
  enabled: true,
  configKey: "fs",
};

describe("ExtensionSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue("null");
    storeState.listExtensions.mockReset();
    storeState.setExtensionEnabled.mockReset();
    storeState.addExtension.mockReset();
    storeState.removeExtension.mockReset();
    storeState.listExtensions.mockResolvedValue({
      extensions: [developer, todo, filesystem],
      available: [chatRecall],
      warnings: [],
    });
    storeState.setExtensionEnabled.mockResolvedValue(undefined);
    storeState.addExtension.mockResolvedValue(undefined);
    storeState.removeExtension.mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  it("groups official extensions and user-added ones", async () => {
    render(<ExtensionSettings />);

    expect(await screen.findByText("默认扩展（1）")).toBeInTheDocument();
    expect(screen.getByText("可用扩展（2）")).toBeInTheDocument();
    expect(screen.getByText("自行添加（1）")).toBeInTheDocument();
    expect(screen.getByText("Developer")).toBeInTheDocument();
    expect(screen.getByText("Todo")).toBeInTheDocument();
    expect(screen.getByText("Chat Recall")).toBeInTheDocument();
    expect(screen.getByText("fs")).toBeInTheDocument();
    expect(screen.getByText("MCP")).toBeInTheDocument();
  });

  it("filters extensions by name or description", async () => {
    render(<ExtensionSettings />);
    await screen.findByText("Developer");

    fireEvent.change(screen.getByLabelText("搜索扩展…"), {
      target: { value: "todo" },
    });

    expect(screen.getByText("Todo")).toBeInTheDocument();
    expect(screen.queryByText("Developer")).not.toBeInTheDocument();
    expect(screen.queryByText("Chat Recall")).not.toBeInTheDocument();
  });

  it("shows backend warnings", async () => {
    storeState.listExtensions.mockResolvedValue({
      extensions: [developer],
      available: [],
      warnings: ["扩展配置有误"],
    });
    render(<ExtensionSettings />);

    expect(await screen.findByText("扩展配置有误")).toBeInTheDocument();
  });

  it("adds a custom stdio extension", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<ExtensionSettings />);
    await screen.findByText("Developer");

    fireEvent.click(screen.getByRole("button", { name: "添加扩展" }));
    fireEvent.change(screen.getByLabelText("扩展名称"), {
      target: { value: "my-ext" },
    });
    fireEvent.change(screen.getByLabelText("扩展描述"), {
      target: { value: "my extension" },
    });
    fireEvent.change(screen.getByLabelText("命令"), {
      target: { value: "npx -y @scope/server C:\\work" },
    });
    fireEvent.change(screen.getByLabelText("键 1"), {
      target: { value: "TOKEN" },
    });
    fireEvent.change(screen.getByLabelText("值 1"), {
      target: { value: "abc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加扩展" }));

    await waitFor(() =>
      expect(storeState.addExtension).toHaveBeenCalledWith(
        {
          type: "mcp",
          server: {
            name: "my-ext",
            command: "npx",
            args: ["-y", "@scope/server", "C:\\work"],
            env: [{ name: "TOKEN", value: "abc" }],
          },
          description: "my extension",
          timeout: 300,
        },
        true,
      ),
    );
    expect(await screen.findByText("已添加扩展“my-ext”")).toBeInTheDocument();
    confirm.mockRestore();
  });

  it("cancels adding a command extension", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<ExtensionSettings />);
    await screen.findByText("Developer");

    fireEvent.click(screen.getByRole("button", { name: "添加扩展" }));
    fireEvent.change(screen.getByLabelText("扩展名称"), {
      target: { value: "my-ext" },
    });
    fireEvent.change(screen.getByLabelText("命令"), {
      target: { value: "npx -y @scope/server" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加扩展" }));

    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(storeState.addExtension).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("adds a custom HTTP extension", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<ExtensionSettings />);
    await screen.findByText("Developer");

    fireEvent.click(screen.getByRole("button", { name: "添加扩展" }));
    fireEvent.change(screen.getByLabelText("扩展名称"), {
      target: { value: "remote" },
    });
    fireEvent.change(screen.getByLabelText("类型"), {
      target: { value: "http" },
    });
    fireEvent.change(screen.getByLabelText("HTTP 地址"), {
      target: { value: "https://example.com/mcp" },
    });
    fireEvent.change(screen.getByLabelText("键 1"), {
      target: { value: "Authorization" },
    });
    fireEvent.change(screen.getByLabelText("值 1"), {
      target: { value: "Bearer x" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加扩展" }));

    await waitFor(() =>
      expect(storeState.addExtension).toHaveBeenCalledWith(
        {
          type: "mcp",
          server: {
            type: "http",
            name: "remote",
            url: "https://example.com/mcp",
            headers: [{ name: "Authorization", value: "Bearer x" }],
          },
          description: undefined,
          timeout: 300,
        },
        true,
      ),
    );
    confirm.mockRestore();
  });

  it("toggles a configured extension", async () => {
    render(<ExtensionSettings />);
    await screen.findByText("Todo");

    fireEvent.click(screen.getByRole("checkbox", { name: "启用 Todo" }));

    await waitFor(() =>
      expect(storeState.setExtensionEnabled).toHaveBeenCalledWith(
        "todo",
        true,
      ),
    );
  });

  it("adds an available extension when enabled", async () => {
    render(<ExtensionSettings />);
    await screen.findByText("Chat Recall");

    fireEvent.click(
      screen.getByRole("checkbox", { name: "启用 Chat Recall" }),
    );

    await waitFor(() =>
      expect(storeState.addExtension).toHaveBeenCalledWith(
        chatRecall.extension,
        true,
      ),
    );
  });

  it("only lets user-added extensions be removed", async () => {
    render(<ExtensionSettings />);
    await screen.findByText("fs");

    expect(
      screen.queryByRole("button", { name: "移除 Developer" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "移除 Todo" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "移除 Chat Recall" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "移除 fs" }),
    ).toBeInTheDocument();
  });

  it("removes a user-added extension after confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<ExtensionSettings />);
    await screen.findByText("fs");

    fireEvent.click(screen.getByRole("button", { name: "移除 fs" }));

    await waitFor(() =>
      expect(storeState.removeExtension).toHaveBeenCalledWith("fs"),
    );
    confirm.mockRestore();
  });
});
