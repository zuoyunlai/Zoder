import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { invokeMock, isTauriMock, listeners, listenControl } = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
  isTauriMock: vi.fn<() => boolean>(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  listenControl: {
    hold: false,
    resolvers: [] as Array<() => void>,
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: (e: unknown) => void) => {
    listeners.set(event, handler as (event: { payload: unknown }) => void);
    if (listenControl.hold) {
      await new Promise<void>((resolve) => {
        listenControl.resolvers.push(resolve);
      });
    }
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

import type { ReactElement } from "react";
import { TerminalPanel } from "./TerminalPanel";
import type { TerminalInfo } from "./TerminalPanel";
import { resetAll, setBinding } from "../shortcuts/store";
import { useAppStore } from "../state/store";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";
import { setLanguage } from "../i18n";

const WORKSPACE = "C:\\work";

/**
 * TerminalPanel contributes the `terminal` commands through `useShortcutScope`, which
 * requires a provider. `commands={[]}` is enough: the contribution carries its own
 * metadata from the registry.
 */
function renderPanel(ui: ReactElement) {
  return render(<ShortcutProvider commands={[]}>{ui}</ShortcutProvider>);
}

const info: TerminalInfo = {
  id: "term-1",
  running: true,
  exitCode: null,
  cwd: "C:\\work",
  shell: "PowerShell",
  cols: 100,
  rows: 30,
  kind: "local",
  profileId: null,
};

const sshInfo: TerminalInfo = {
  ...info,
  id: "ssh-1",
  kind: "ssh",
  profileId: "prod",
  cwd: "/srv/app",
  shell: "ssh",
};

let terminalList: TerminalInfo[] = [];
let startCount = 0;
let sshStartCount = 0;

function snapshotIds(): string[] {
  return invokeMock.mock.calls
    .filter(([command]) => command === "terminal_snapshot")
    .map(([, args]) => (args as { id: string }).id);
}

describe("TerminalPanel", () => {
  beforeEach(() => {
    listeners.clear();
    listenControl.hold = false;
    listenControl.resolvers.length = 0;
    terminalState.instances.length = 0;
    invokeMock.mockReset();
    isTauriMock.mockReset();
    isTauriMock.mockReturnValue(true);
    terminalList = [];
    startCount = 0;
    sshStartCount = 0;
    useAppStore.setState({
      terminalTabs: [],
      activeTerminalId: null,
      workspaceScope: "local",
      remoteProfileId: null,
      remoteState: "idle",
    });
    invokeMock.mockImplementation(async (command: string, args?: unknown) => {
      if (command === "terminal_list") return terminalList;
      if (command === "terminal_start") {
        startCount += 1;
        return { ...info, id: `term-${startCount}` };
      }
      if (command === "terminal_snapshot") return "history";
      if (command === "terminal_resize") return info;
      if (command === "backend_list") {
        return {
          activeId: "bundled",
          profiles: [{ id: "prod", name: "Production" }],
        };
      }
      if (command === "terminal_start_ssh") {
        sshStartCount += 1;
        const started = args as { profileId: string; workspace: string };
        return {
          ...sshInfo,
          id: `ssh-${sshStartCount}`,
          profileId: started.profileId,
          cwd: started.workspace,
        };
      }
      if (command === "terminal_restart") {
        const restarted = args as { id: string; workspace: string };
        const base = restarted.id === "ssh-1" ? sshInfo : info;
        return { ...base, id: restarted.id, cwd: restarted.workspace };
      }
      return undefined;
    });
  });

  afterEach(() => {
    cleanup();
    resetAll();
  });

  it("advertises the terminal keys on the new-tab and close buttons", async () => {
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));

    const newTab = screen.getByRole("button", {
      name: "新建终端 (Ctrl+Shift+T)",
    });
    expect(newTab).toHaveAttribute("title", "新建终端 (Ctrl+Shift+T)");
    expect(newTab).toHaveAttribute("aria-label", "新建终端 (Ctrl+Shift+T)");
    expect(newTab).toHaveAttribute("aria-keyshortcuts", "Control+Shift+T");

    const title = screen.getAllByRole("tab")[0].textContent ?? "";
    const close = screen.getByRole("button", {
      name: `关闭终端 ${title} (Ctrl+Shift+W)`,
    });
    expect(close).toHaveAttribute(
      "title",
      `关闭终端 ${title} (Ctrl+Shift+W)`,
    );
    expect(close).toHaveAttribute(
      "aria-label",
      `关闭终端 ${title} (Ctrl+Shift+W)`,
    );
    expect(close).toHaveAttribute("aria-keyshortcuts", "Control+Shift+W");
  });

  it("says unbound and drops aria-keyshortcuts for a removed tab key", async () => {
    setBinding("terminal.close-tab", null);

    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));

    const title = screen.getAllByRole("tab")[0].textContent ?? "";
    const close = screen.getByRole("button", {
      name: `关闭终端 ${title} (未绑定)`,
    });
    expect(close).toHaveAttribute("title", `关闭终端 ${title} (未绑定)`);
    expect(close).toHaveAttribute(
      "aria-label",
      `关闭终端 ${title} (未绑定)`,
    );
    expect(close).not.toHaveAttribute("aria-keyshortcuts");

    // The sibling command keeps its own key.
    const newTab = screen.getByRole("button", {
      name: "新建终端 (Ctrl+Shift+T)",
    });
    expect(newTab).toHaveAttribute("title", "新建终端 (Ctrl+Shift+T)");
  });

  it("shows an unavailable notice in the browser", () => {
    isTauriMock.mockReturnValue(false);
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);

    expect(screen.getByText("终端仅桌面端可用")).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("starts a terminal, restores the snapshot and forwards input", async () => {
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);

    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    expect(screen.getAllByRole("tab")[0]).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(invokeMock).toHaveBeenCalledWith("terminal_start", {
      workspace: WORKSPACE,
    });
    await waitFor(() => expect(terminalState.instances).toHaveLength(1));
    const terminal = terminalState.instances[0];
    await waitFor(() => expect(terminal.writes).toContain("history"));
    expect(snapshotIds()).toContain("term-1");

    terminal.emitData("echo hi\r");
    expect(invokeMock).toHaveBeenCalledWith("terminal_input", {
      id: "term-1",
      data: "echo hi\r",
    });
  });

  it("splits large pastes into bounded input calls", async () => {
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(terminalState.instances).toHaveLength(1));
    const terminal = terminalState.instances[0];
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));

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

  it("unlistens when terminal listen resolves after unmount", async () => {
    listenControl.hold = true;
    const view = renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(listenControl.resolvers.length).toBeGreaterThan(0));
    view.unmount();
    const resolvers = listenControl.resolvers.splice(0);
    for (const resolve of resolvers) resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listeners.has("terminal://output")).toBe(false);
    expect(listeners.has("terminal://exit")).toBe(false);
    listenControl.hold = false;
  });

  it("stops a terminal that starts after the panel unmounts", async () => {
    let resolveStart!: (value: TerminalInfo) => void;
    const base = invokeMock.getMockImplementation();
    invokeMock.mockImplementation(
      (command: string, args?: unknown) => {
        if (command === "terminal_start") {
          return new Promise<TerminalInfo>((resolve) => {
            resolveStart = resolve;
          });
        }
        return base ? base(command, args) : Promise.resolve(undefined);
      },
    );
    const view = renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(resolveStart).toBeDefined());
    view.unmount();
    resolveStart({ ...info, id: "term-late" });

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("terminal_stop", {
        id: "term-late",
      }),
    );
    expect(useAppStore.getState().terminalTabs).toHaveLength(0);
  });

  it("writes streamed output and shows the exit code", async () => {
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(listeners.has("terminal://output")).toBe(true));
    const terminal = terminalState.instances[0];

    listeners.get("terminal://output")?.({
      payload: { id: "term-1", data: "hello\r\n" },
    });
    expect(terminal.writes).toContain("hello\r\n");

    listeners.get("terminal://exit")?.({ payload: { id: "term-1", code: 3 } });
    expect((await screen.findAllByText("退出码 3")).length).toBeGreaterThan(0);
  });

  it("buffers live output until the snapshot is replayed", async () => {
    let resolveSnapshot: (value: string) => void = () => {};
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "terminal_list") return [];
      if (command === "terminal_start") return info;
      if (command === "terminal_snapshot") {
        return new Promise<string>((resolve) => {
          resolveSnapshot = resolve;
        });
      }
      return undefined;
    });
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(terminalState.instances).toHaveLength(1));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("terminal_snapshot", {
        id: "term-1",
      }),
    );
    const terminal = terminalState.instances[0];

    listeners.get("terminal://output")?.({
      payload: { id: "term-1", data: "live" },
    });
    expect(terminal.writes).not.toContain("live");

    resolveSnapshot("history");
    await waitFor(() => expect(terminal.writes).toEqual(["history", "live"]));
  });

  it("stops, restarts and clears", async () => {
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(terminalState.instances).toHaveLength(1));
    const terminal = terminalState.instances[0];
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));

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
        id: "term-1",
        workspace: WORKSPACE,
      }),
    );
    expect(terminal.resetCount).toBeGreaterThanOrEqual(1);
  });

  it("creates, switches and closes tabs", async () => {
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));

    fireEvent.click(screen.getAllByRole("button", { name: /^新建终端/ })[0]);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    expect(screen.getAllByRole("tab")[1]).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await waitFor(() => expect(snapshotIds()).toContain("term-2"));

    const first = screen.getAllByRole("tab")[0];
    fireEvent.click(first);
    await waitFor(() => expect(snapshotIds()).toContain("term-1"));
    expect(screen.getAllByRole("tab")[0]).toHaveAttribute(
      "aria-selected",
      "true",
    );

    fireEvent.click(
      screen.getAllByRole("button", { name: /^关闭终端 / })[0],
    );
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("terminal_stop", {
        id: "term-1",
      }),
    );
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
  });

  it("marks tabs with independent exit codes", async () => {
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    fireEvent.click(screen.getAllByRole("button", { name: /^新建终端/ })[0]);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));

    listeners.get("terminal://exit")?.({ payload: { id: "term-1", code: 2 } });

    await waitFor(() =>
      expect(screen.getAllByRole("tab")[0]).toHaveTextContent("退出码 2"),
    );
    expect(screen.getAllByRole("tab")[1]).not.toHaveTextContent("退出码");
  });

  it("disables new tabs at the limit", async () => {
    const seeded = Array.from({ length: 8 }, (_, index) => ({
      id: `t${index}`,
      title: `PowerShell ${index + 1}`,
      workspace: WORKSPACE,
    }));
    terminalList = seeded.map((tab) => ({ ...info, id: tab.id }));
    useAppStore.setState({
      terminalTabs: seeded,
      activeTerminalId: seeded[0].id,
    });

    renderPanel(<TerminalPanel workspace={WORKSPACE} />);

    expect(await screen.findByText("最多 8 个终端")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^新建终端/ }),
    ).toBeDisabled();
  });

  it("moves between tabs with the arrow keys and opens one with the shortcut", async () => {
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    fireEvent.click(screen.getAllByRole("button", { name: /^新建终端/ })[0]);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));

    const first = screen.getAllByRole("tab")[0];
    fireEvent.click(first);
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(screen.getAllByRole("tab")[1]).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Only a target inside the panel reaches the terminal scope (FR-011); a window
    // target would fall through to the global layer, which owns no terminal rows.
    fireEvent.keyDown(screen.getAllByRole("tab")[1], {
      key: "t",
      ctrlKey: true,
      shiftKey: true,
    });
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(3));
    expect(screen.getAllByRole("tab")[2]).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("closes the active tab with Ctrl+Shift+W inside the terminal", async () => {
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    fireEvent.click(screen.getAllByRole("button", { name: /^新建终端/ })[0]);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));

    const [firstTab, active] = screen.getAllByRole("tab");
    expect(active).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(active, { key: "w", ctrlKey: true, shiftKey: true });

    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    expect(screen.getAllByRole("tab")[0]).toHaveTextContent(
      firstTab.textContent ?? "",
    );
    expect(useAppStore.getState().terminalTabs.map((tab) => tab.id)).toEqual([
      "term-1",
    ]);
    expect(invokeMock).toHaveBeenCalledWith("terminal_stop", { id: "term-2" });
  });

  it("ignores Ctrl+Shift+T outside the terminal context", async () => {
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));

    // FR-011: the terminal scope only matches while the target is inside the panel.
    // NFR-001: an unmatched key is not cancelled and starts no tab.
    const notCancelled = fireEvent.keyDown(document.body, {
      key: "t",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(notCancelled).toBe(true);
    expect(startCount).toBe(1);
    expect(screen.getAllByRole("tab")).toHaveLength(1);

    const notCancelledOnWindow = fireEvent.keyDown(window, {
      key: "w",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(notCancelledOnWindow).toBe(true);
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(invokeMock).not.toHaveBeenCalledWith("terminal_stop", {
      id: "term-1",
    });
  });

  it("keeps terminal control keys away from the global layer", async () => {
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));

    const tab = screen.getAllByRole("tab")[0];
    const combos: KeyboardEventInit[] = [
      // Interrupt and clear are the shell's, never a shortcut (FR-011).
      { key: "c", ctrlKey: true },
      { key: "k", ctrlKey: true },
      { key: "Escape" },
    ];

    for (const combo of combos) {
      // `fireEvent.keyDown` returns false once preventDefault ran, so `true` is the
      // proof that the dispatcher left the key alone (NFR-001/FR-009).
      expect(fireEvent.keyDown(tab, combo)).toBe(true);
    }

    // No terminal command ran: no tab opened, none closed, no process stopped.
    expect(startCount).toBe(1);
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(invokeMock).not.toHaveBeenCalledWith("terminal_stop", {
      id: "term-1",
    });
  });

  it("leaves bare Escape and Ctrl+K untouched outside the panel too", async () => {
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));

    // The panel scope is the only owner of these keys here; a body or window target
    // reaches the global layer, which owns no terminal row (FR-011).
    const outsideEscape = fireEvent.keyDown(document.body, { key: "Escape" });
    const outsideCtrlK = fireEvent.keyDown(window, { key: "k", ctrlKey: true });

    expect(outsideEscape).toBe(true);
    expect(outsideCtrlK).toBe(true);
    expect(startCount).toBe(1);
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(invokeMock).not.toHaveBeenCalledWith("terminal_stop", {
      id: "term-1",
    });
  });

  it("keeps tabs across remounts", async () => {
    const view = renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    terminalList = [{ ...info, id: "term-1" }];
    view.unmount();

    renderPanel(<TerminalPanel workspace={WORKSPACE} />);

    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("terminal_snapshot", {
        id: "term-1",
      }),
    );
  });

  it("keeps tabs and processes across ten remounts", async () => {
    const view = renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    fireEvent.click(screen.getAllByRole("button", { name: /^新建终端/ })[0]);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    terminalList = [
      { ...info, id: "term-1", running: true },
      { ...info, id: "term-2", running: true },
    ];

    for (let cycle = 0; cycle < 10; cycle += 1) {
      view.unmount();
      const next = renderPanel(<TerminalPanel workspace={WORKSPACE} />);
      await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
      if (cycle < 9) next.unmount();
    }

    expect(
      invokeMock.mock.calls.filter(([command]) => command === "terminal_stop"),
    ).toHaveLength(0);
  });

  it("shows a start failure with a retry", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "terminal_list") return [];
      if (command === "terminal_start") throw new Error("no conpty");
      return undefined;
    });
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);

    expect(
      await screen.findByText(/终端启动失败：.*no conpty/),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /^新建终端/ }).length,
    ).toBeGreaterThan(0);
  });

  it("shows_ssh_badge_for_ssh_terminal", async () => {
    terminalList = [sshInfo];
    useAppStore.setState({
      terminalTabs: [{ id: "ssh-1", title: "prod", workspace: "/srv/app" }],
      activeTerminalId: "ssh-1",
    });

    renderPanel(<TerminalPanel workspace={WORKSPACE} />);

    // The badge only appears once `terminal_list` reported kind="ssh" (T012).
    const badge = await screen.findByTestId("terminal-ssh-badge");
    expect(badge).toHaveTextContent("SSH");
    const tab = screen.getByRole("tab");
    expect(tab).toHaveTextContent("SSH");
    expect(tab).toHaveTextContent("SSH: prod");
    // The header names the profile and keeps the POSIX cwd untouched (FR-006).
    expect(
      screen.getAllByText(/SSH: prod · \/srv\/app/).length,
    ).toBeGreaterThan(0);
  });

  it("hides_ssh_badge_for_local_terminal", async () => {
    terminalList = [info, sshInfo];
    useAppStore.setState({
      terminalTabs: [
        { id: "term-1", title: "PowerShell 1", workspace: WORKSPACE },
        { id: "ssh-1", title: "prod", workspace: "/srv/app" },
      ],
      activeTerminalId: "term-1",
    });

    renderPanel(<TerminalPanel workspace={WORKSPACE} />);

    // Waiting for the SSH badge proves the metadata landed, so the absence on
    // the local tab is a real result and not an unresolved render.
    expect(await screen.findAllByTestId("terminal-ssh-badge")).toHaveLength(1);
    const [local, ssh] = screen.getAllByRole("tab");
    expect(local).not.toHaveTextContent("SSH");
    expect(ssh).toHaveTextContent("SSH");
  });

  it("reuses_tab_bar_for_ssh_terminal", async () => {
    terminalList = [info, sshInfo];
    useAppStore.setState({
      terminalTabs: [
        { id: "term-1", title: "PowerShell 1", workspace: WORKSPACE },
        { id: "ssh-1", title: "prod", workspace: "/srv/app" },
      ],
      activeTerminalId: "term-1",
    });

    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await screen.findAllByTestId("terminal-ssh-badge");

    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(
      screen.getByRole("button", {
        name: "关闭终端 SSH: prod (Ctrl+Shift+W)",
      }),
    ).toBeInTheDocument();

    fireEvent.click(tabs[1]);

    // The shared tab bar replays the SSH terminal through the same snapshot path.
    await waitFor(() => expect(snapshotIds()).toContain("ssh-1"));
    expect(screen.getAllByRole("tab")[1]).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("restarts an exited ssh terminal through the shared restart path", async () => {
    terminalList = [{ ...sshInfo, running: false, exitCode: 0 }];
    useAppStore.setState({
      terminalTabs: [{ id: "ssh-1", title: "prod", workspace: "/srv/app" }],
      activeTerminalId: "ssh-1",
    });

    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await screen.findByTestId("terminal-ssh-badge");

    fireEvent.click(screen.getByRole("button", { name: "重启" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("terminal_restart", {
        id: "ssh-1",
        workspace: "/srv/app",
      }),
    );
    expect(
      screen.getByRole("button", {
        name: "关闭终端 SSH: prod (Ctrl+Shift+W)",
      }),
    ).toBeInTheDocument();
  });

  // ---- T014: SSH tab lifecycle -------------------------------------------

  const sshTab = { id: "ssh-1", title: "prod", workspace: "/srv/app" };
  const localTab = { id: "term-1", title: "PowerShell 1", workspace: WORKSPACE };

  it("adds_an_ssh_tab_started_outside_the_panel", async () => {
    terminalList = [info];
    useAppStore.setState({
      terminalTabs: [localTab],
      activeTerminalId: "term-1",
    });
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    expect(screen.queryByTestId("terminal-ssh-badge")).toBeNull();

    // `terminal_start_ssh` runs outside the panel (FR-006): the tab appears in the
    // bar and the next `terminal_list` read carries its kind and profileId.
    terminalList = [info, sshInfo];
    act(() => {
      useAppStore.getState().addTerminalTab(sshTab);
      useAppStore.getState().setActiveTerminalId("ssh-1");
    });

    expect(await screen.findByTestId("terminal-ssh-badge")).toHaveTextContent(
      "SSH",
    );
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tabs[1]).toHaveTextContent("prod");
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    // The shared replay path is used for the new SSH tab as well.
    await waitFor(() => expect(snapshotIds()).toContain("ssh-1"));
    expect(
      screen.getAllByText(/SSH: prod · \/srv\/app/).length,
    ).toBeGreaterThan(0);
  });

  it("replays_and_streams_ssh_output", async () => {
    terminalList = [sshInfo];
    useAppStore.setState({
      terminalTabs: [sshTab],
      activeTerminalId: "ssh-1",
    });
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(terminalState.instances).toHaveLength(1));
    const term = terminalState.instances[0];

    // The ring the T014 reader fills is what `terminal_snapshot` returns here.
    await waitFor(() => expect(snapshotIds()).toContain("ssh-1"));
    await waitFor(() => expect(term.writes).toContain("history"));
    await waitFor(() => expect(listeners.has("terminal://output")).toBe(true));

    listeners.get("terminal://output")?.({
      payload: { id: "ssh-1", data: "remote line\r\n" },
    });
    expect(term.writes).toContain("remote line\r\n");

    // A neighbouring tab's output never lands in this one.
    listeners.get("terminal://output")?.({
      payload: { id: "term-9", data: "other terminal" },
    });
    expect(term.writes).not.toContain("other terminal");
  });

  it("shows_the_ssh_exit_code_from_the_output_reader", async () => {
    terminalList = [sshInfo];
    useAppStore.setState({
      terminalTabs: [sshTab],
      activeTerminalId: "ssh-1",
    });
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await screen.findByTestId("terminal-ssh-badge");
    await waitFor(() => expect(listeners.has("terminal://exit")).toBe(true));
    expect(screen.getByRole("tab")).not.toHaveTextContent("退出码");

    listeners.get("terminal://exit")?.({
      payload: { id: "ssh-1", code: 127 },
    });

    // Tab label and header both surface the code the reader reported.
    await waitFor(() =>
      expect(screen.getByRole("tab")).toHaveTextContent("退出码 127"),
    );
    expect(screen.getAllByText("退出码 127").length).toBeGreaterThan(1);
    // The exit keeps the SSH identity, and the restart path stays available.
    expect(screen.getByTestId("terminal-ssh-badge")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重启" })).toBeInTheDocument();
  });

  it("closes_an_ssh_tab_without_touching_the_local_one", async () => {
    terminalList = [info, sshInfo];
    useAppStore.setState({
      terminalTabs: [localTab, sshTab],
      activeTerminalId: "term-1",
    });
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await screen.findByTestId("terminal-ssh-badge");

    fireEvent.click(
      screen.getByRole("button", {
        name: "关闭终端 SSH: prod (Ctrl+Shift+W)",
      }),
    );

    // Closing routes through `terminal_stop`, which kills and waits the child.
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("terminal_stop", { id: "ssh-1" }),
    );
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
    expect(screen.queryByTestId("terminal-ssh-badge")).toBeNull();
    expect(useAppStore.getState().terminalTabs.map((tab) => tab.id)).toEqual([
      "term-1",
    ]);
    expect(invokeMock).not.toHaveBeenCalledWith("terminal_stop", {
      id: "term-1",
    });
  });

  it("starts an ssh tab when the workspace scope is remote", async () => {
    useAppStore.setState({
      workspace: "/srv/app",
      workspaceScope: "remote",
      remoteState: "connected",
      remoteProfileId: "prod",
    });
    renderPanel(<TerminalPanel workspace="/srv/app" />);

    const tab = await screen.findByRole("tab");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("terminal_start_ssh", {
        profileId: "prod",
        workspace: "/srv/app",
      }),
    );
    expect(
      invokeMock.mock.calls.some(([command]) => command === "terminal_start"),
    ).toBe(false);
    expect(tab).toHaveTextContent("SSH: Production");
    expect(screen.getByTestId("terminal-ssh-badge")).toHaveTextContent("SSH:");

    fireEvent.click(
      screen.getAllByRole("button", { name: /^新建终端/ })[0],
    );
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    expect(
      invokeMock.mock.calls.filter(
        ([command]) => command === "terminal_start_ssh",
      ),
    ).toHaveLength(2);
  });

  it("refuses to start an ssh tab before a remote workspace is connected", async () => {
    setLanguage("en");
    try {
      useAppStore.setState({
        workspace: "/srv/app",
        workspaceScope: "remote",
        remoteState: "idle",
        remoteProfileId: null,
      });
      renderPanel(<TerminalPanel workspace="/srv/app" />);

      expect(
        await screen.findByText(/Connect to the remote workspace first/),
      ).toBeInTheDocument();
      expect(
        invokeMock.mock.calls.some(
          ([command]) =>
            command === "terminal_start_ssh" || command === "terminal_start",
        ),
      ).toBe(false);
    } finally {
      setLanguage("zh");
    }
  });

  it("keeps ssh terminal output out of the session transcript", async () => {
    terminalList = [sshInfo];
    useAppStore.setState({
      terminalTabs: [sshTab],
      activeTerminalId: "ssh-1",
    });
    renderPanel(<TerminalPanel workspace={WORKSPACE} />);
    await waitFor(() => expect(terminalState.instances).toHaveLength(1));
    await waitFor(() => expect(listeners.has("terminal://output")).toBe(true));
    const itemsBefore = useAppStore.getState().items;
    const stateBefore = JSON.stringify(useAppStore.getState().items);

    listeners.get("terminal://output")?.({
      payload: { id: "ssh-1", data: "secret remote output" },
    });
    listeners.get("terminal://exit")?.({
      payload: { id: "ssh-1", code: 0 },
    });

    expect(terminalState.instances[0].writes).toContain("secret remote output");
    expect(useAppStore.getState().items).toBe(itemsBefore);
    expect(JSON.stringify(useAppStore.getState().items)).toBe(stateBefore);
  });

  // R4c: the terminal panel is part of the remote surface, so its copy has to
  // parse in English too. The EN entry is load-bearing: without it the notice
  // keeps the Chinese sentence and the assertion below fails.
  it("renders the English copy when the language is English", () => {
    isTauriMock.mockReturnValue(false);
    setLanguage("en");
    try {
      renderPanel(<TerminalPanel workspace={WORKSPACE} />);

      expect(
        screen.getByText("The terminal is available in the desktop app only"),
      ).toBeInTheDocument();
    } finally {
      setLanguage("zh");
    }
  });
});
