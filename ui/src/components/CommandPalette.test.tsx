import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CommandPalette, type Command } from "./CommandPalette";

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

afterEach(cleanup);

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
});
