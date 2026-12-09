import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setLanguage } from "../../i18n";
import { useAppStore } from "../../state/store";
import { AutonomySettings } from "./AutonomySettings";

const tools = [
  {
    name: "developer__shell",
    description: "Run a command",
    parameters: ["command"],
    permission: "ask_before",
    inputSchema: {},
  },
  {
    name: "developer__tree",
    description: "List files",
    parameters: [],
    permission: "ask_before",
    inputSchema: {},
  },
  {
    name: "developer__edit",
    description: "Delete a file",
    parameters: [],
    permission: "ask_before",
    inputSchema: {},
  },
  {
    name: "github__create_issue",
    description: "Open a GitHub issue",
    parameters: [],
    permission: "ask_before",
    inputSchema: {},
  },
];

const listTools = vi.fn().mockResolvedValue(tools);
const setToolPermissions = vi.fn().mockResolvedValue(undefined);

describe("AutonomySettings", () => {
  beforeEach(() => {
    listTools.mockClear();
    setToolPermissions.mockClear();
    useAppStore.setState({
      currentId: "s1",
      listTools,
      setToolPermissions,
    } as never);
  });

  afterEach(() => {
    cleanup();
    setLanguage("zh");
  });

  it("lists tools and saves a single permission change", async () => {
    render(<AutonomySettings />);

    const select = await screen.findByLabelText("developer__shell 权限");
    fireEvent.change(select, { target: { value: "never_allow" } });

    expect(setToolPermissions).toHaveBeenCalledWith([
      { toolName: "developer__shell", permission: "never_allow" },
    ]);
  });

  it("applies the shell preset to execute tools", async () => {
    render(<AutonomySettings />);

    await screen.findByText("developer__shell");
    fireEvent.click(screen.getByRole("button", { name: "Shell 需询问" }));

    expect(setToolPermissions).toHaveBeenCalledWith([
      { toolName: "developer__shell", permission: "ask_before" },
    ]);
  });

  it("applies the destructive preset to edit tools", async () => {
    render(<AutonomySettings />);

    await screen.findByText("developer__edit");
    fireEvent.click(screen.getByRole("button", { name: "破坏性工具禁止" }));

    expect(setToolPermissions).toHaveBeenCalledWith([
      { toolName: "developer__edit", permission: "never_allow" },
    ]);
  });

  it("filters tools by the search query", async () => {
    render(<AutonomySettings />);
    await screen.findByText("developer__tree");

    fireEvent.change(screen.getByLabelText("搜索工具…"), {
      target: { value: "shell" },
    });

    expect(screen.queryByText("developer__tree")).not.toBeInTheDocument();
    expect(screen.getByText("developer__shell")).toBeInTheDocument();
  });

  it("shows Chinese descriptions for built-in tools and keeps the original as a tooltip", async () => {
    render(<AutonomySettings />);
    await screen.findByText("developer__shell");

    const description = screen.getByText(
      "在当前目录执行 shell 命令，返回 stdout 和 stderr；超长输出会写入临时文件。",
    );
    expect(description).toHaveAttribute("title", "Run a command");
  });

  it("shows the backend description for unknown tools", async () => {
    render(<AutonomySettings />);
    await screen.findByText("github__create_issue");

    expect(screen.getByText("Open a GitHub issue")).toBeInTheDocument();
  });

  it("keeps the backend description when the language is English", async () => {
    setLanguage("en");
    render(<AutonomySettings />);
    await screen.findByText("developer__shell");

    expect(screen.getByText("Run a command")).toBeInTheDocument();
    expect(
      screen.queryByText(
        "在当前目录执行 shell 命令，返回 stdout 和 stderr；超长输出会写入临时文件。",
      ),
    ).not.toBeInTheDocument();
  });

  it("matches the Chinese description in the search filter", async () => {
    render(<AutonomySettings />);
    await screen.findByText("developer__shell");

    fireEvent.change(screen.getByLabelText("搜索工具…"), {
      target: { value: "临时文件" },
    });

    expect(screen.getByText("developer__shell")).toBeInTheDocument();
    expect(screen.queryByText("developer__tree")).not.toBeInTheDocument();
  });

  it("asks for a session when none is selected", () => {
    useAppStore.setState({ currentId: null } as never);
    render(<AutonomySettings />);
    expect(
      screen.getByText("选择一个会话后可配置工具权限"),
    ).toBeInTheDocument();
  });
});
