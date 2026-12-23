import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackendDiscoveryWizard } from "./BackendDiscoveryWizard";
import { useAppStore } from "../../state/store";
import { loadOnboarding, resetOnboardingForTests } from "../../onboarding";
import type { BackendListView, DiscoveredBackend } from "../../backendProfiles";

const discoverMock = vi.fn();
const listMock = vi.fn();
const resolveMock = vi.fn();
const testMock = vi.fn();
const saveMock = vi.fn();
const setDefaultMock = vi.fn();

vi.mock("../../backendAdmin", () => ({
  discoverBackends: (...args: unknown[]) => discoverMock(...args),
  listBackends: (...args: unknown[]) => listMock(...args),
  resolveBackendPreset: (...args: unknown[]) => resolveMock(...args),
  testBackend: (...args: unknown[]) => testMock(...args),
  saveBackend: (...args: unknown[]) => saveMock(...args),
  setDefaultBackend: (...args: unknown[]) => setDefaultMock(...args),
}));

const CANDIDATES: DiscoveredBackend[] = [
  {
    presetId: "claude-code",
    label: "Claude Code",
    command: "npx",
    args: ["-y", "@agentclientprotocol/claude-agent-acp@0.116.0"],
    available: true,
    group: "discovered",
    resolved: "C:\\Program Files\\nodejs\\npx.cmd",
    dependencies: [
      { token: "node", available: true, resolved: ["C:\\node\\node.exe"] },
      { token: "npx", available: true, resolved: ["C:\\node\\npx.cmd"] },
    ],
    minVersion: "0.116.0",
    surface: "structured",
    authHint: "claude-login",
    sourceUrl: "https://www.npmjs.com/package/@agentclientprotocol/claude-agent-acp",
    verified: { status: "verified", verifiedAt: "2026-12-10" },
  },
  {
    presetId: "gemini",
    label: "Gemini CLI",
    command: "gemini",
    args: ["--acp"],
    available: false,
    group: "needs-dependency",
    dependencies: [{ token: "gemini", available: false, resolved: [] }],
    surface: "structured",
    authHint: "gemini-login",
    verified: { status: "user-installed", verifiedAt: "2026-12-09" },
  },
];

const LIST: BackendListView = { version: 1, activeId: "bundled", profiles: [] };

describe("BackendDiscoveryWizard (P1 T019/T020)", () => {
  beforeEach(() => {
    localStorage.clear();
    resetOnboardingForTests();
    discoverMock.mockReset().mockResolvedValue(CANDIDATES);
    listMock.mockReset().mockResolvedValue(LIST);
    resolveMock.mockReset().mockResolvedValue({
      command: "C:\\node\\node.exe",
      args: ["npx-cli.js", "-y", "@agentclientprotocol/claude-agent-acp@0.116.0"],
    });
    testMock.mockReset().mockResolvedValue({
      ok: true,
      problems: [],
      hash: "hash-1",
      confirmed: false,
    });
    saveMock.mockReset().mockResolvedValue(LIST);
    setDefaultMock.mockReset().mockResolvedValue(LIST);
    useAppStore.setState({ discoveryWizardOpen: true });
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState({ discoveryWizardOpen: false });
  });

  it("walks detect → select → confirm → done and saves with trusted_hash", async () => {
    render(<BackendDiscoveryWizard />);
    expect(screen.getByRole("dialog", { name: "发现本机后端" })).toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getByText(/发现 2 个候选/)).toBeInTheDocument(),
    );
    const next = screen.getByRole("button", { name: "下一步" });
    expect(next).not.toBeDisabled();
    fireEvent.click(next);

    expect(screen.getByText("Claude Code")).toBeInTheDocument();
    expect(screen.getByText("需要依赖 · 1")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "确认 1 个后端" }));
    await waitFor(() =>
      expect(screen.getByText("C:\\node\\node.exe")).toBeInTheDocument(),
    );
    expect(screen.getByText("最低要求版本")).toBeInTheDocument();
    expect(
      screen.getByText("外部后端以当前用户权限运行，不继承 Zoder 的 goose 补丁。"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "确认并添加" }));
    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
    expect(testMock).toHaveBeenCalledWith(
      expect.objectContaining({ trustedHash: null }),
    );
    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "claude-code",
        trustedHash: "hash-1",
        preset: "claude-code",
      }),
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "完成" })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    expect(
      screen.getByText("已添加 1 个后端（跳过 0 个）"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Claude Code" }));
    await waitFor(() =>
      expect(setDefaultMock).toHaveBeenCalledWith("claude-code"),
    );

    fireEvent.click(screen.getByRole("button", { name: "开始使用" }));
    expect(useAppStore.getState().discoveryWizardOpen).toBe(false);
    expect(loadOnboarding().shown).toBe(true);
  });

  it("closes on skip and records the device-level shown flag", async () => {
    render(<BackendDiscoveryWizard />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "跳过" })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "跳过" }));
    expect(useAppStore.getState().discoveryWizardOpen).toBe(false);
    expect(loadOnboarding().shown).toBe(true);
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("traps Tab focus inside the dialog and honours Esc (P1 T021)", async () => {
    render(<BackendDiscoveryWizard />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "下一步" })).not.toBeDisabled(),
    );
    const dialog = screen.getByRole("dialog", { name: "发现本机后端" });
    const title = screen.getByRole("heading", { name: "发现本机后端" });
    expect(document.activeElement).toBe(title);

    // Forward Tab from the title lands on the first focusable control.
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(screen.getByRole("button", { name: "跳过" })).toHaveFocus();

    // Tab from the last control wraps to the first instead of escaping.
    const next = screen.getByRole("button", { name: "下一步" });
    next.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(screen.getByRole("button", { name: "跳过" })).toHaveFocus();

    // Shift+Tab from the first control wraps to the last.
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(next).toHaveFocus();

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(useAppStore.getState().discoveryWizardOpen).toBe(false);
  });

  it("stays interactive while a discovery scan is still pending (P1 T024)", async () => {
    let resolveScan!: (value: DiscoveredBackend[]) => void;
    discoverMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveScan = resolve;
      }),
    );
    listMock.mockResolvedValueOnce(LIST);
    render(<BackendDiscoveryWizard />);
    expect(screen.getByText("正在检测…")).toBeInTheDocument();
    const next = screen.getByRole("button", { name: "下一步" });
    expect(next).toBeDisabled();
    // The user can still dismiss the modal while the probe is pending.
    expect(screen.getByRole("button", { name: "跳过" })).not.toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "跳过" }));
    expect(useAppStore.getState().discoveryWizardOpen).toBe(false);
    resolveScan(CANDIDATES);
  });

  it("shows a failed card that can be retried", async () => {
    testMock
      .mockResolvedValueOnce({
        ok: false,
        problems: ["命令不存在"],
        hash: "h",
        confirmed: false,
      })
      .mockResolvedValueOnce({
        ok: true,
        problems: [],
        hash: "hash-2",
        confirmed: true,
      });
    render(<BackendDiscoveryWizard />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "下一步" })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "确认 1 个后端" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "确认并添加" })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "确认并添加" }));
    await waitFor(() => expect(screen.getByText("命令不存在")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({ trustedHash: "hash-2" }),
    );
  });
});
