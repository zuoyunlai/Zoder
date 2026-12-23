import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { InitializeResponse } from "@agentclientprotocol/sdk";

const token = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";

const CLAUDE_INFO: InitializeResponse = {
  protocolVersion: 1,
  agentInfo: { name: "claude", version: "1.0.0" },
  agentCapabilities: {},
};

const { storeState, listBackendsMock, getAuditStatsMock } = vi.hoisted(() => ({
  storeState: {
    currentId: "s1" as string | null,
    getDiagnostics: vi.fn(),
    backendInfo: null as unknown,
    backendStatus: null as unknown,
  },
  listBackendsMock: vi.fn(),
  getAuditStatsMock: vi.fn(async () => []),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("../../backendAdmin", () => ({
  listBackends: listBackendsMock,
  getAuditStats: getAuditStatsMock,
}));

vi.mock("../../state/store", () => {
  const useAppStore = (selector: (state: typeof storeState) => unknown) =>
    selector(storeState);
  (useAppStore as unknown as { getState: () => typeof storeState }).getState =
    () => storeState;
  return { useAppStore };
});

import {
  recordCapabilityProbe,
  resetCapabilityProbes,
} from "../../backendCapabilities";
import { DiagnosticsSettings } from "./DiagnosticsSettings";

const report = {
  system: {
    provider: "deepseek",
    model: "deepseek-chat",
    os: "windows",
    osVersion: "11",
    architecture: "x86_64",
    appVersion: "1.2.0",
  },
  errors: [{ message: "boom" }],
  extensions: { enabled: ["developer"] },
  logs: {
    cli: [{ path: "cli.log", content: `token ${token}`, truncated: false }],
    llm: [],
  },
};

describe("DiagnosticsSettings", () => {
  beforeEach(() => {
    storeState.currentId = "s1";
    storeState.backendInfo = null;
    storeState.backendStatus = null;
    storeState.getDiagnostics.mockReset();
    storeState.getDiagnostics.mockResolvedValue(report);
    listBackendsMock.mockReset();
    listBackendsMock.mockResolvedValue({
      version: 1,
      activeId: "bundled",
      profiles: [
        {
          id: "bundled",
          name: "goose",
          transport: { kind: "bundled" },
          trustedHash: null,
          builtin: true,
          trusted: true,
        },
      ],
    });
    getAuditStatsMock.mockReset();
    getAuditStatsMock.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    resetCapabilityProbes();
  });

  it("generates a summary and a full report", async () => {
    render(<DiagnosticsSettings />);

    fireEvent.click(screen.getByRole("button", { name: "生成摘要" }));

    await waitFor(() =>
      expect(storeState.getDiagnostics).toHaveBeenCalledWith("summary"),
    );
    expect((await screen.findAllByText(/deepseek-chat/)).length).toBeGreaterThan(0);
    expect(screen.getByText("boom")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "生成完整报告" }));

    await waitFor(() =>
      expect(storeState.getDiagnostics).toHaveBeenCalledWith("full"),
    );
  });

  it("copies the report with tokens redacted", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const view = render(<DiagnosticsSettings />);
    fireEvent.click(screen.getByRole("button", { name: "生成完整报告" }));
    await screen.findAllByText(/deepseek-chat/);

    fireEvent.click(screen.getByRole("button", { name: "复制 JSON" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = String(writeText.mock.calls[0][0]);
    expect(copied).not.toContain(token);
    expect(copied).toContain("deepseek-chat");
    view.unmount();
  });

  it("passes real backend profile names into the usage and audit panel", async () => {
    listBackendsMock.mockResolvedValueOnce({
      version: 1,
      activeId: "bundled",
      profiles: [
        {
          id: "bundled",
          name: "goose",
          transport: { kind: "bundled" },
          trustedHash: null,
          builtin: true,
          trusted: true,
        },
        {
          id: "claude",
          name: "Claude Code",
          transport: {
            kind: "stdio",
            command: "claude",
            args: [],
            cwd: "",
            envNames: [],
          },
          trustedHash: "confirmed",
        },
      ],
    });
    render(<DiagnosticsSettings />);

    expect(await screen.findByText("Claude Code")).toBeInTheDocument();
    expect(screen.getByText("goose（内置）")).toBeInTheDocument();
    expect(listBackendsMock).toHaveBeenCalledTimes(1);
  });

  it("requires an active session", () => {
    storeState.currentId = null;
    render(<DiagnosticsSettings />);

    expect(
      screen.getByRole("button", { name: "生成摘要" }),
    ).toBeDisabled();
    expect(screen.getByText("请先选择会话")).toBeInTheDocument();
  });

  it("explains the unsupported backend instead of loading a report", () => {
    storeState.backendInfo = CLAUDE_INFO;
    storeState.backendStatus = {
      generation: 1,
      activeId: "claude",
      kind: "bundled",
      state: "ready",
    };
    recordCapabilityProbe("diagnostics", false);
    render(<DiagnosticsSettings />);

    expect(screen.getByRole("status")).toHaveTextContent(
      "当前后端不支持该功能",
    );
    expect(
      screen.queryByRole("button", { name: "生成摘要" }),
    ).not.toBeInTheDocument();
  });
});
