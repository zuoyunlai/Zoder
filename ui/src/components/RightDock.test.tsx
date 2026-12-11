import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(() => false),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

import { setFeatureEnabled } from "../features";
import { useAppStore } from "../state/store";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";
import { RightDock, isRightMode } from "./RightDock";

const props = {
  workspace: "G:\\work",
  listDir: async () => [],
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
  setFeatureEnabled("Terminal", false);
});

describe("RightDock browser mode", () => {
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
    invokeMock.mockResolvedValue('<button data-choice="a">A</button>');

    render(<RightDock {...props} mode="companion" onModeChange={() => {}} />);

    expect(await screen.findByText("可视化选项")).toBeInTheDocument();
  });

  it("shows a hint when there is no companion screen", async () => {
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
