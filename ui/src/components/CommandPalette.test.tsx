import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent,  screen } from "@testing-library/react";
import {
  recordCapabilityProbe,
  resetCapabilityProbes,
} from "../backendCapabilities";
import { setLanguage } from "../i18n";
import { useAppStore } from "../state/store";
import { CommandPalette, type Command } from "./CommandPalette";

import { renderWithShortcuts as render } from "../test-utils";

const commands: Command[] = [
  {
    id: "session.new",
    title: "新建会话",
    keywords: ["new", "chat"],
    section: "会话",
    run: vi.fn(),
  },
  {
    id: "settings.models",
    title: "设置：模型供应商",
    keywords: ["provider"],
    section: "设置",
    run: vi.fn(),
  },
  {
    id: "settings.mcp",
    title: "设置：MCP 服务器",
    keywords: ["mcp"],
    section: "设置",
    run: vi.fn(),
  },
];

const onClose = vi.fn();

beforeEach(() => {
  localStorage.clear();
  for (const command of commands) {
    (command.run as ReturnType<typeof vi.fn>).mockClear();
  }
  onClose.mockClear();
});

const gatedCommands: Command[] = [
  ...commands,
  {
    id: "session.export",
    title: "导出当前会话",
    keywords: ["export"],
    section: "会话",
    capability: "sessionOps",
    run: vi.fn(),
  },
];

function setBackend(agentName: string) {
  useAppStore.setState({
    backendInfo: {
      protocolVersion: 1,
      agentInfo: { name: agentName, version: "1.0.0" },
      agentCapabilities:
        agentName === "goose"
          ? ({ _meta: { goose: {} } } as never)
          : ({} as never),
    },
  });
}

afterEach(() => {
  cleanup();
  resetCapabilityProbes();
  useAppStore.setState({ backendInfo: null, backendStatus: null });
});

describe("CommandPalette", () => {
  it("renders nothing when closed", () => {
    const { container } = render(
      <CommandPalette open={false} commands={commands} onClose={onClose} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("filters by title and keywords", () => {
    render(<CommandPalette open commands={commands} onClose={onClose} />);

    fireEvent.change(screen.getByLabelText("搜索命令"), {
      target: { value: "mcp" },
    });

    expect(screen.getByText("设置：MCP 服务器")).toBeInTheDocument();
    expect(screen.queryByText("新建会话")).not.toBeInTheDocument();
  });

  it("navigates with arrows and runs with Enter", () => {
    render(<CommandPalette open commands={commands} onClose={onClose} />);

    const input = screen.getByLabelText("搜索命令");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(commands[1].run).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it("closes on Escape", () => {
    render(<CommandPalette open commands={commands} onClose={onClose} />);

    fireEvent.keyDown(screen.getByLabelText("搜索命令"), { key: "Escape" });

    expect(onClose).toHaveBeenCalled();
  });

  it("restores focus to the element that opened it", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "open palette";
    document.body.appendChild(trigger);
    trigger.focus();

    const { rerender } = render(
      <CommandPalette open={false} commands={commands} onClose={onClose} />,
    );
    rerender(<CommandPalette open commands={commands} onClose={onClose} />);
    // The input is focused on a 0ms timer; let it fire so that closing really
    // moves focus off the trigger (otherwise this test proves nothing).
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });
    expect(screen.getByLabelText("搜索命令")).toHaveFocus();

    rerender(<CommandPalette open={false} commands={commands} onClose={onClose} />);

    // Without this a chained Escape lands on body and misses every handler.
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it("puts recently used commands first", () => {
    localStorage.setItem(
      "zoder.commandRecency",
      JSON.stringify(["settings.mcp"]),
    );
    render(<CommandPalette open commands={commands} onClose={onClose} />);

    const options = screen.getAllByRole("option");
    expect(options[0]).toHaveTextContent("设置：MCP 服务器");
  });

  it("remembers the command it ran", () => {
    render(<CommandPalette open commands={commands} onClose={onClose} />);

    fireEvent.click(screen.getByText("设置：MCP 服务器"));

    expect(
      JSON.parse(localStorage.getItem("zoder.commandRecency") ?? "{}").value,
    ).toEqual(["settings.mcp"]);
  });

  it("notifies the caller about the command it ran", () => {
    const onCommandRun = vi.fn();
    render(
      <CommandPalette
        open
        commands={commands}
        onClose={onClose}
        onCommandRun={onCommandRun}
      />,
    );

    fireEvent.click(screen.getByText("新建会话"));

    expect(onCommandRun).toHaveBeenCalledWith(commands[0]);
  });

  it("runs the command before closing, so a toggling command sees it open", () => {
    const order: string[] = [];
    const toggle: Command = {
      id: "palette.open",
      title: "命令面板",
      section: "通用",
      run: () => {
        order.push("run");
      },
    };
    render(
      <CommandPalette
        open
        commands={[toggle]}
        onClose={() => order.push("close")}
      />,
    );

    fireEvent.click(screen.getByText("命令面板"));

    expect(order).toEqual(["run", "close"]);
  });
});

describe("CommandPalette shortcut hints", () => {
  const shortcutCommands: Command[] = [
    {
      id: "palette.open",
      title: "命令面板",
      keywords: ["palette.open"],
      section: "通用",
      shortcut: "Ctrl+K",
      shortcutSearch: "ctrl+k",
      run: vi.fn(),
    },
    {
      id: "app.settings",
      title: "设置",
      keywords: ["app.settings"],
      section: "通用",
      shortcut: "Ctrl+,",
      shortcutSearch: "ctrl+,",
      run: vi.fn(),
    },
    {
      id: "sidebar.toggle",
      title: "切换左侧栏",
      keywords: ["sidebar.toggle"],
      section: "视图",
      run: vi.fn(),
    },
  ];

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    setLanguage("zh");
  });

  it("renders a kbd hint only for commands that have a shortcut", () => {
    const { container } = render(
      <CommandPalette open commands={shortcutCommands} onClose={onClose} />,
    );

    const hints = [...container.querySelectorAll("kbd")];
    expect(hints.map((hint) => hint.textContent)).toEqual(["Ctrl+K", "Ctrl+,"]);
    expect(
      screen.getByText("切换左侧栏").closest("li")?.querySelector("kbd"),
    ).toBeNull();
  });

  it("finds a command by typing its shortcut", () => {
    render(
      <CommandPalette open commands={shortcutCommands} onClose={onClose} />,
    );

    fireEvent.change(screen.getByLabelText("搜索命令"), {
      target: { value: "ctrl+k" },
    });

    expect(screen.getByText("命令面板")).toBeInTheDocument();
    expect(screen.queryByText("设置")).not.toBeInTheDocument();
    expect(screen.queryByText("切换左侧栏")).not.toBeInTheDocument();
  });

  it("finds a command by its translated title and section", () => {
    setLanguage("en");
    render(
      <CommandPalette open commands={shortcutCommands} onClose={onClose} />,
    );

    fireEvent.change(screen.getByLabelText("Search commands"), {
      target: { value: "toggle sidebar" },
    });

    expect(screen.getByText("Toggle sidebar")).toBeInTheDocument();
    expect(screen.queryByText("Command palette")).not.toBeInTheDocument();
    expect(screen.queryByText("Settings")).not.toBeInTheDocument();
  });
});

describe("CommandPalette availability gate", () => {
  function availabilityCommands(gate: () => boolean): Command[] {
    return [
      {
        id: "dock.terminal",
        title: "终端",
        keywords: ["terminal"],
        section: "视图",
        isEnabled: gate,
        run: vi.fn(),
      },
      {
        id: "sidebar.toggle",
        title: "切换左侧栏",
        keywords: ["sidebar.toggle"],
        section: "视图",
        run: vi.fn(),
      },
    ];
  }

  it("hides a disabled command from the initial list and from search", () => {
    render(
      <CommandPalette
        open
        commands={availabilityCommands(() => false)}
        onClose={onClose}
      />,
    );

    // AC-012: with the Terminal feature off the row is absent even before typing.
    expect(screen.queryByText("终端")).not.toBeInTheDocument();
    expect(screen.getByText("切换左侧栏")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("搜索命令"), {
      target: { value: "终端" },
    });

    expect(screen.queryByText("终端")).not.toBeInTheDocument();
    expect(screen.getByText("未找到命令")).toBeInTheDocument();
  });

  it("shows the same row once the gate flips and the palette rerenders", () => {
    let enabled = false;
    const commands = availabilityCommands(() => enabled);
    const { rerender } = render(
      <CommandPalette open commands={commands} onClose={onClose} />,
    );

    expect(screen.queryByText("终端")).not.toBeInTheDocument();

    // The gate is read at render time, not memoized: flipping it must reveal the row.
    enabled = true;
    rerender(<CommandPalette open commands={commands} onClose={onClose} />);

    expect(screen.getByText("终端")).toBeInTheDocument();
  });

  it("clamps the selection when a gate flip shrinks the list", () => {
    const terminalRun = vi.fn();
    const sidebarRun = vi.fn();
    let enabled = true;
    const rows: Command[] = [
      {
        id: "dock.terminal",
        title: "终端",
        section: "视图",
        isEnabled: () => enabled,
        run: terminalRun,
      },
      {
        id: "sidebar.toggle",
        title: "切换左侧栏",
        section: "视图",
        run: sidebarRun,
      },
    ];
    const { rerender } = render(
      <CommandPalette open commands={rows} onClose={onClose} />,
    );

    const input = screen.getByLabelText("搜索命令");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    enabled = false;
    rerender(<CommandPalette open commands={rows} onClose={onClose} />);

    // The old index 1 is now past the end: Enter must target the only visible row.
    fireEvent.keyDown(input, { key: "Enter" });

    expect(sidebarRun).toHaveBeenCalledTimes(1);
    expect(terminalRun).not.toHaveBeenCalled();
  });
});

describe("CommandPalette capability gate", () => {
  it("hides a command the active backend does not offer", () => {
    setBackend("claude");
    recordCapabilityProbe("sessionOps", false);
    render(
      <CommandPalette open commands={gatedCommands} onClose={onClose} />,
    );

    expect(screen.queryByText("导出当前会话")).not.toBeInTheDocument();
    expect(screen.getByText("新建会话")).toBeInTheDocument();
  });

  it("shows the same command on a goose backend", () => {
    setBackend("goose");
    render(
      <CommandPalette open commands={gatedCommands} onClose={onClose} />,
    );

    expect(screen.getByText("导出当前会话")).toBeInTheDocument();
  });

  it("shows gated commands while the handshake is unknown", () => {
    render(
      <CommandPalette open commands={gatedCommands} onClose={onClose} />,
    );

    expect(screen.getByText("导出当前会话")).toBeInTheDocument();
    expect(screen.getByText("新建会话")).toBeInTheDocument();
  });
});
