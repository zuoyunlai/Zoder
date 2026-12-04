import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { storeState } = vi.hoisted(() => ({
  storeState: {
    listExtensions: vi.fn(),
    setExtensionEnabled: vi.fn(),
    addExtension: vi.fn(),
    removeExtension: vi.fn(),
  },
}));

vi.mock("../../state/store", () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}));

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

  it("shows backend warnings", async () => {
    storeState.listExtensions.mockResolvedValue({
      extensions: [developer],
      available: [],
      warnings: ["扩展配置有误"],
    });
    render(<ExtensionSettings />);

    expect(await screen.findByText("扩展配置有误")).toBeInTheDocument();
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
