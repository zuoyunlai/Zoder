import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { invokeMock, isTauriMock, listeners } = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
  isTauriMock: vi.fn<() => boolean>(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: (e: unknown) => void) => {
    listeners.set(event, handler as (event: { payload: unknown }) => void);
    return () => listeners.delete(event);
  }),
}));

const terminalState = vi.hoisted(() => ({
  instances: [] as Array<{
    writes: string[];
    cleared: number;
    resetCount: number;
    disposed: boolean;
    emitData: (data: string) => void;
  }>,
}));

vi.mock("@xterm/xterm", () => {
  class FakeTerminal {
    cols = 100;
    rows = 30;
    writes: string[] = [];
    cleared = 0;
    resetCount = 0;
    disposed = false;
    private dataHandler: ((data: string) => void) | null = null;

    constructor() {
      terminalState.instances.push(this);
    }
    loadAddon() {}
    open() {}
    focus() {}
    write(data: string) {
      this.writes.push(data);
    }
    clear() {
      this.cleared += 1;
    }
    reset() {
      this.resetCount += 1;
    }
    dispose() {
      this.disposed = true;
    }
    onData(handler: (data: string) => void) {
      this.dataHandler = handler;
      return { dispose: () => {} };
    }
    emitData(data: string) {
      this.dataHandler?.(data);
    }
  }
  return { Terminal: FakeTerminal };
});

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));

import { TerminalPanel } from "./TerminalPanel";

const WORKSPACE = "C:\\work";

const info = {
  id: "term-1",
  running: true,
  exitCode: null,
  cwd: "C:\\work",
  shell: "PowerShell",
  cols: 100,
  rows: 30,
};

describe("TerminalPanel", () => {
  beforeEach(() => {
    listeners.clear();
    terminalState.instances.length = 0;
    invokeMock.mockReset();
    isTauriMock.mockReset();
    isTauriMock.mockReturnValue(true);
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "terminal_start") return info;
      if (command === "terminal_snapshot") return "history";
      if (command === "terminal_resize") return info;
      if (command === "terminal_restart") return { ...info, id: "term-2" };
      return undefined;
    });
  });

  afterEach(cleanup);

  it("shows an unavailable notice in the browser", () => {
    isTauriMock.mockReturnValue(false);
    render(<TerminalPanel workspace={WORKSPACE} />);

    expect(screen.getByText("终端仅桌面端可用")).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("starts a terminal, restores the snapshot and forwards input", async () => {
    render(<TerminalPanel workspace={WORKSPACE} />);

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("terminal_start", {
        workspace: WORKSPACE,
      }),
    );
    await waitFor(() => expect(terminalState.instances).toHaveLength(1));
    const terminal = terminalState.instances[0];
    await waitFor(() => expect(terminal.writes).toContain("history"));

    terminal.emitData("echo hi\r");
    expect(invokeMock).toHaveBeenCalledWith("terminal_input", {
      id: "term-1",
      data: "echo hi\r",
    });
  });

  it("splits large pastes into bounded input calls", async () => {
    render(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(terminalState.instances).toHaveLength(1));
    const terminal = terminalState.instances[0];
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("terminal_start", {
        workspace: WORKSPACE,
      }),
    );

    const payload = "x".repeat(20_000);
    terminal.emitData(payload);

    await waitFor(() => {
      const chunks = invokeMock.mock.calls
        .filter(([command]) => command === "terminal_input")
        .map(([, args]) => (args as { data: string }).data);
      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks.every((chunk) => chunk.length <= 8 * 1024)).toBe(true);
      expect(chunks.join("")).toBe(payload);
    });
  });

  it("writes streamed output and shows the exit code", async () => {
    render(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(listeners.has("terminal://output")).toBe(true));
    const terminal = terminalState.instances[0];

    listeners.get("terminal://output")?.({
      payload: { id: "term-1", data: "hello\r\n" },
    });
    expect(terminal.writes).toContain("hello\r\n");

    listeners.get("terminal://exit")?.({ payload: { id: "term-1", code: 3 } });
    expect(await screen.findByText("退出码 3")).toBeInTheDocument();
  });

  it("stops, restarts and clears", async () => {
    render(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(terminalState.instances).toHaveLength(1));
    const terminal = terminalState.instances[0];

    fireEvent.click(screen.getByRole("button", { name: "清屏" }));
    expect(terminal.cleared).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("terminal_stop", {
        id: "term-1",
      }),
    );

    fireEvent.click(await screen.findByRole("button", { name: "重启" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("terminal_restart", {
        workspace: WORKSPACE,
      }),
    );
    expect(terminal.resetCount).toBe(1);
  });

  it("shows a start failure with a retry", async () => {
    invokeMock.mockRejectedValueOnce(new Error("no conpty"));
    render(<TerminalPanel workspace={WORKSPACE} />);

    expect(
      await screen.findByText(/终端启动失败：.*no conpty/),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: "重启" }).length,
    ).toBeGreaterThan(0);
  });
});
