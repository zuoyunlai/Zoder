import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { setFeatureEnabled } from "../features";
import { TerminalBackendPanel } from "./TerminalBackendPanel";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => true),
}));

afterEach(() => {
  cleanup();
  setFeatureEnabled("TerminalBackend", false);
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
});
