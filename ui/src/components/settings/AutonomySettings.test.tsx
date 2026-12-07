import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

  afterEach(cleanup);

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

  it("asks for a session when none is selected", () => {
    useAppStore.setState({ currentId: null } as never);
    render(<AutonomySettings />);
    expect(
      screen.getByText("选择一个会话后可配置工具权限"),
    ).toBeInTheDocument();
  });
});
