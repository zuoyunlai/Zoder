import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { setFeatureEnabled } from "../features";
import { TerminalBackendPanel } from "./TerminalBackendPanel";
import { useAppStore } from "../state/store";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => true),
}));

afterEach(() => {
  cleanup();
  setFeatureEnabled("TerminalBackend", false);
  useAppStore.setState({ workspace: "" });
  vi.clearAllMocks();
});

describe("TerminalBackendPanel (Phase 5 T053)", () => {
  it("polls terminal-backend terminals and shows raw + cleansed views", async () => {
    setFeatureEnabled("TerminalBackend", true);
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === "terminal_list") {
        return [{ id: "t1", running: true, kind: "terminal-backend", shell: "node" }];
      }
      if (command === "terminal_snapshot") return "\u001b[32mready\u001b[0m";
      return null;
    });
    render(<TerminalBackendPanel />);
    expect(await screen.findByText("终端托管后端")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByLabelText("清洗后的对话转录").textContent).toBe("ready"),
    );
    expect(screen.getByLabelText("可见的原始终端").textContent).toContain("\u001b[32m");
  });

  it("stays hidden when there is no terminal-backend session", async () => {
    setFeatureEnabled("TerminalBackend", true);
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockImplementation(async (command: string) =>
      command === "terminal_list" ? [] : null,
    );
    render(<TerminalBackendPanel />);
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(screen.queryByText("终端托管后端")).toBeNull();
  });

  it("starts a saved terminal profile with the current workspace and stops it by profile", async () => {
    setFeatureEnabled("TerminalBackend", true);
    useAppStore.setState({ workspace: "C:\\work" });
    let started = false;
    let stopped = false;
    const calls: Array<{ command: string; args: unknown }> = [];
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockImplementation(async (command: string, args?: unknown) => {
      calls.push({ command, args });
      if (command === "backend_list") {
        return {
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
              id: "cli-agent",
              name: "CLI Agent",
              transport: {
                kind: "terminal",
                command: "node",
                args: ["agent.mjs"],
                cwd: "",
                envNames: [],
              },
              trustedHash: "confirmed",
            },
          ],
        };
      }
      if (command === "terminal_backend_start_saved") {
        started = true;
        return {
          id: "term-started",
          running: true,
          cwd: "C:\\work",
          shell: "node",
          cols: 100,
          rows: 30,
          kind: "terminal-backend",
          profileId: "cli-agent",
        };
      }
      if (command === "terminal_backend_stop") {
        stopped = true;
        return null;
      }
      if (command === "terminal_list") {
        return started && !stopped
          ? [
              {
                id: "term-started",
                running: true,
                cwd: "C:\\work",
                shell: "node",
                cols: 100,
                rows: 30,
                kind: "terminal-backend",
                profileId: "cli-agent",
              },
            ]
          : [];
      }
      if (command === "terminal_snapshot") return "\u001b[32mready\u001b[0m";
      if (command === "terminal_backend_list") {
        return started && !stopped
          ? [
              {
                terminalId: "term-started",
                profileId: "cli-agent",
                running: true,
                liveness: "live",
                tier: "terminal-hosted",
              },
            ]
          : [];
      }
      return null;
    });
    render(<TerminalBackendPanel />);
    const startButton = await screen.findByRole("button", {
      name: "启动终端托管后端",
    });
    fireEvent.click(startButton);
    await waitFor(() =>
      expect(calls).toContainEqual({
        command: "terminal_backend_start_saved",
        args: { backendId: "cli-agent", workspace: "C:\\work" },
      }),
    );
    await waitFor(() => expect(screen.getByText(/CLI Agent · 运行中/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "停止终端托管后端" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        command: "terminal_backend_stop",
        args: { profileId: "cli-agent" },
      }),
    );
  });
});
