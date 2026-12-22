import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(() => false),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

import { setFeatureEnabled } from "../features";
import { REMOTE_UNAVAILABLE_TEXT } from "../i18n";
import { resetAll, setBinding } from "../shortcuts/store";
import { useAppStore } from "../state/store";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";
import { RightDock, isRightMode } from "./RightDock";

const props = {
  workspace: "G:\\work",
  listDir: async () => ({ entries: [], truncated: false }),
  selectedFile: null,
  fileContent: null,
  fileError: null,
  onOpenFile: () => {},
  onCloseFile: () => {},
  onClosePanel: () => {},
  items: [],
  previewUrl: null,
  onClosePreview: () => {},
  desktop: true,
};

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
  isTauriMock.mockReturnValue(false);
  setFeatureEnabled("Terminal", false);
  resetAll();
});

describe("RightDock shortcut hints", () => {
  it("titles the home entries with their dock keys", () => {
    setFeatureEnabled("Terminal", true);

    render(<RightDock {...props} mode="home" onModeChange={() => {}} />);

    const files = screen.getByRole("button", { name: /^文件/ });
    expect(files).toHaveAttribute("title", "文件 (Ctrl+Shift+E)");
    expect(files).toHaveAttribute("aria-keyshortcuts", "Control+Shift+E");

    const terminal = screen.getByRole("button", { name: /^终端/ });
    expect(terminal).toHaveAttribute("title", "终端 (Ctrl+J)");
    expect(terminal).toHaveAttribute("aria-keyshortcuts", "Control+J");
  });

  it("titles the files and terminal tabs with their dock keys", () => {
    setFeatureEnabled("Terminal", true);

    render(<RightDock {...props} mode="browser" onModeChange={() => {}} />);

    const filesTab = screen.getByRole("button", {
      name: "文件 (Ctrl+Shift+E)",
    });
    expect(filesTab).toHaveAttribute("title", "文件 (Ctrl+Shift+E)");
    expect(filesTab).toHaveAttribute("aria-label", "文件 (Ctrl+Shift+E)");
    expect(filesTab).toHaveAttribute("aria-keyshortcuts", "Control+Shift+E");

    const terminalTab = screen.getByRole("button", {
      name: "终端 (Ctrl+J)",
    });
    expect(terminalTab).toHaveAttribute("title", "终端 (Ctrl+J)");
    expect(terminalTab).toHaveAttribute("aria-label", "终端 (Ctrl+J)");
    expect(terminalTab).toHaveAttribute("aria-keyshortcuts", "Control+J");

    // Tabs without a command keep a plain title and no key attribute.
    const browserTab = screen.getByRole("button", { name: "浏览器" });
    expect(browserTab).toHaveAttribute("title", "浏览器");
    expect(browserTab).not.toHaveAttribute("aria-keyshortcuts");
  });

  it("says unbound and drops aria-keyshortcuts for a removed dock key", () => {
    setBinding("dock.files", null);

    render(<RightDock {...props} mode="browser" onModeChange={() => {}} />);

    const filesTab = screen.getByRole("button", { name: "文件 (未绑定)" });
    expect(filesTab).toHaveAttribute("title", "文件 (未绑定)");
    expect(filesTab).toHaveAttribute("aria-label", "文件 (未绑定)");
    expect(filesTab).not.toHaveAttribute("aria-keyshortcuts");
  });

  it("advertises no key on the terminal entry while the feature is off", () => {
    render(<RightDock {...props} mode="home" onModeChange={() => {}} />);

    const terminal = screen.getByRole("button", { name: /^终端/ });
    expect(terminal).toBeDisabled();
    expect(terminal).not.toHaveAttribute("title");
    expect(terminal).not.toHaveAttribute("aria-keyshortcuts");
  });

  it("updates the hint when a binding changes after mount", () => {
    setFeatureEnabled("Terminal", true);

    render(<RightDock {...props} mode="home" onModeChange={() => {}} />);

    const terminal = screen.getByRole("button", { name: /^终端/ });
    expect(terminal).toHaveAttribute("title", "终端 (Ctrl+J)");

    // The store subscription rerenders the row; no remount, same DOM node.
    act(() => setBinding("dock.terminal", [{ key: "j", ctrl: true, alt: true }]));

    expect(
      screen.getByRole("button", { name: /^终端/ }),
    ).toHaveAttribute("title", "终端 (Ctrl+Alt+J)");
  });
});

describe("RightDock browser mode", () => {
  it("explains that the Git panel is desktop-only", () => {
    render(<RightDock {...props} mode="git" onModeChange={() => {}} />);

    expect(
      screen.getByText("Git 面板仅在桌面端可用"),
    ).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("sandboxes the preview frame", () => {
    render(
      <RightDock
        {...props}
        previewUrl="http://127.0.0.1:9999/t/"
        mode="browser"
        onModeChange={() => {}}
      />,
    );

    const frame = screen.getByTitle("预览");
    expect(frame).toHaveAttribute("src", "http://127.0.0.1:9999/t/");
    expect(frame).toHaveAttribute(
      "sandbox",
      "allow-scripts allow-forms allow-modals",
    );
  });
});

describe("RightDock side chat mode", () => {
  afterEach(() => {
    useAppStore.setState({ currentId: null, sideChat: null });
  });

  it("opens the side chat from home", () => {
    const onModeChange = vi.fn();

    render(<RightDock {...props} mode="home" onModeChange={onModeChange} />);
    fireEvent.click(screen.getByText("侧边对话"));

    expect(onModeChange).toHaveBeenCalledWith("sidechat");
  });

  it("renders the side chat empty state", () => {
    useAppStore.setState({ currentId: "s1" });

    render(<RightDock {...props} mode="sidechat" onModeChange={() => {}} />);

    expect(
      screen.getByRole("button", { name: "开始侧边对话" }),
    ).toBeInTheDocument();
  });

  it("asks for a session when none is open", () => {
    render(<RightDock {...props} mode="sidechat" onModeChange={() => {}} />);

    expect(screen.getByText("请先打开一个会话")).toBeInTheDocument();
  });

  it("accepts sidechat as a persisted mode", () => {
    expect(isRightMode("sidechat")).toBe(true);
  });
});

describe("RightDock companion mode", () => {
  it("renders the companion panel in companion mode", async () => {
    isTauriMock.mockReturnValue(true);
    invokeMock.mockResolvedValue('<button data-choice="a">A</button>');

    render(<RightDock {...props} mode="companion" onModeChange={() => {}} />);

    expect(await screen.findByText("可视化选项")).toBeInTheDocument();
  });

  it("shows a hint when there is no companion screen", async () => {
    isTauriMock.mockReturnValue(true);
    invokeMock.mockRejectedValue(new Error("not found"));

    render(<RightDock {...props} mode="companion" onModeChange={() => {}} />);

    expect(
      await screen.findByText(/还没有可视化屏幕/),
    ).toBeInTheDocument();
  });

  it("switches to companion mode from home", () => {
    const onModeChange = vi.fn();

    render(<RightDock {...props} mode="home" onModeChange={onModeChange} />);
    fireEvent.click(screen.getByText("可视化"));

    expect(onModeChange).toHaveBeenCalledWith("companion");
  });

  it("accepts companion as a persisted mode", () => {
    expect(isRightMode("companion")).toBe(true);
    expect(isRightMode("nope")).toBe(false);
  });

  it("lets the companion iframe fill the dock", async () => {
    isTauriMock.mockReturnValue(true);
    invokeMock.mockResolvedValue('<button data-choice="a">A</button>');

    render(<RightDock {...props} mode="companion" onModeChange={() => {}} />);
    const frame = await screen.findByTitle("可视化选项");

    expect(frame.className).toContain("flex-1");
    expect(frame.className).not.toContain("h-[360px]");
  });

  it("keeps the terminal disabled until the feature is enabled", () => {
    render(<RightDock {...props} mode="home" onModeChange={() => {}} />);

    expect(screen.getByRole("button", { name: /终端/ })).toBeDisabled();
    expect(isRightMode("terminal")).toBe(true);
  });

  it("switches to the terminal mode when enabled", () => {
    setFeatureEnabled("Terminal", true);
    const onModeChange = vi.fn();

    render(<RightDock {...props} mode="home" onModeChange={onModeChange} />);
    fireEvent.click(screen.getByRole("button", { name: /终端/ }));

    expect(onModeChange).toHaveBeenCalledWith("terminal");
  });

  it("shows the desktop-only terminal notice in browser mode", async () => {
    setFeatureEnabled("Terminal", true);

    // TerminalPanel declares the `terminal` shortcut scope, so it needs the provider
    // even in the branch that returns the browser notice.
    render(
      <ShortcutProvider commands={[]}>
        <RightDock {...props} mode="terminal" onModeChange={() => {}} />
      </ShortcutProvider>,
    );

    expect(
      await screen.findByText("终端仅桌面端可用"),
    ).toBeInTheDocument();
  });
});

describe("RightDock remote disabled states", () => {
  afterEach(() => {
    useAppStore.setState({ workspaceScope: "local" });
  });

  it("disables git and changes tabs in remote scope but keeps the terminal tab", () => {
    setFeatureEnabled("Terminal", true);
    useAppStore.setState({ workspaceScope: "remote" });

    render(<RightDock {...props} mode="files" onModeChange={() => {}} />);

    const changesTab = screen.getByRole("button", { name: "代码变更" });
    const gitTab = screen.getByRole("button", { name: "Git" });
    const terminalTab = screen.getByRole("button", { name: /^终端/ });
    expect(changesTab).toBeDisabled();
    expect(gitTab).toBeDisabled();
    expect(changesTab).toHaveAttribute(
      "title",
      REMOTE_UNAVAILABLE_TEXT,
    );
    expect(terminalTab).toBeEnabled();
    expect(terminalTab).not.toHaveAttribute(
      "title",
      REMOTE_UNAVAILABLE_TEXT,
    );
  });

  it("shows disabled reason when a remote-disabled mode is active", () => {
    useAppStore.setState({ workspaceScope: "remote" });

    render(<RightDock {...props} mode="git" onModeChange={() => {}} />);

    expect(
      screen.getByText(REMOTE_UNAVAILABLE_TEXT),
    ).toBeInTheDocument();
  });

  it("disables home items for git, changes and terminal in remote scope", () => {
    useAppStore.setState({ workspaceScope: "remote" });

    render(<RightDock {...props} mode="home" onModeChange={() => {}} />);

    const allButtons = screen.getAllByRole("button");
    const changesButton = allButtons.find(
      (button) => button.textContent?.includes("代码变更"),
    );
    const gitButton = allButtons.find(
      (button) => button.textContent?.includes("Git") && !button.textContent?.includes("Git\n"),
    );
    expect(changesButton).toBeTruthy();
    expect(gitButton).toBeTruthy();
    expect(changesButton).toBeDisabled();
    expect(gitButton).toBeDisabled();
  });
});
