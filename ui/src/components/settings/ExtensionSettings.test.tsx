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
  },
  enabled: false,
  configKey: "todo",
};

const filesystem = {
  extension: {
    type: "mcp",
    server: { name: "fs" },
    description: "Filesystem access",
  },
  enabled: true,
  configKey: "fs",
};

describe("ExtensionSettings", () => {
  beforeEach(() => {
    storeState.listExtensions.mockReset();
    storeState.setExtensionEnabled.mockReset();
    storeState.removeExtension.mockReset();
    storeState.listExtensions.mockResolvedValue({
      extensions: [developer, todo, filesystem],
      warnings: [],
    });
    storeState.setExtensionEnabled.mockResolvedValue(undefined);
    storeState.removeExtension.mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  it("lists configured extensions with their kind", async () => {
    render(<ExtensionSettings />);

    expect(await screen.findByText("Developer")).toBeInTheDocument();
    expect(screen.getByText("Todo")).toBeInTheDocument();
    expect(screen.getByText("fs")).toBeInTheDocument();
    expect(screen.getByText("MCP")).toBeInTheDocument();
    expect(screen.getAllByText("平台")).toHaveLength(2);
  });

  it("shows backend warnings", async () => {
    storeState.listExtensions.mockResolvedValue({
      extensions: [developer],
      warnings: ["扩展配置有误"],
    });
    render(<ExtensionSettings />);

    expect(await screen.findByText("扩展配置有误")).toBeInTheDocument();
  });

  it("toggles an extension", async () => {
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

  it("removes an extension after confirmation", async () => {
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
