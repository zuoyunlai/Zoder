import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderWithShortcuts as render } from "../test-utils";

const { invokeMock, runMock, setStateMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  runMock: vi.fn(),
  setStateMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("../state/store", () => {
  const useAppStore = Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) =>
      selector({ runCollaborationTemplate: runMock }),
    {
      getState: () => ({ runCollaborationTemplate: runMock }),
      setState: setStateMock,
    },
  );
  return { useAppStore };
});

import { CollaborationDialog } from "./CollaborationDialog";
import { loadTemplates } from "../collaboration";

const profiles = [
  {
    id: "bundled",
    name: "goose（内置）",
    transport: { kind: "bundled" },
    builtin: true,
    trusted: true,
  },
  {
    id: "alpha",
    name: "Alpha",
    transport: { kind: "stdio", command: "a", args: [], cwd: "", envNames: [] },
    trusted: true,
  },
  {
    id: "beta",
    name: "Beta",
    transport: { kind: "stdio", command: "b", args: [], cwd: "", envNames: [] },
    trusted: true,
  },
];

describe("CollaborationDialog (R4-1)", () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockReset();
    runMock.mockReset();
    runMock.mockResolvedValue({ run: { id: "r1", stages: [] } });
    setStateMock.mockReset();
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "backend_list") {
        return { version: 1, activeId: "bundled", profiles };
      }
      return undefined;
    });
  });
  afterEach(cleanup);

  it("requires explicit backend selection and starts with the chosen mapping", async () => {
    const onClose = vi.fn();
    render(<CollaborationDialog open onClose={onClose} />);
    await screen.findAllByRole("option", { name: "Alpha" });

    fireEvent.change(screen.getByLabelText("协作任务"), {
      target: { value: "修复登录 bug" },
    });
    fireEvent.change(screen.getByLabelText("计划 后端"), {
      target: { value: "alpha" },
    });
    fireEvent.change(screen.getByLabelText("执行 后端"), {
      target: { value: "beta" },
    });
    fireEvent.change(screen.getByLabelText("审查 后端"), {
      target: { value: "bundled" },
    });
    fireEvent.click(screen.getByRole("button", { name: "开始协作" }));

    expect(runMock).toHaveBeenCalledTimes(1);
    const input = runMock.mock.calls[0][0];
    expect(input.task).toBe("修复登录 bug");
    expect(input.backendIds).toEqual(["alpha", "beta", "bundled"]);
    expect(input.isolation).toBe("worktree");
    expect(input.template.stages.map((stage: { backendId: string }) => stage.backendId)).toEqual([
      "alpha",
      "beta",
      "bundled",
    ]);
    expect(onClose).toHaveBeenCalled();
  });

  it("shows validation errors before calling the store", async () => {
    render(<CollaborationDialog open onClose={() => {}} />);
    await screen.findAllByRole("option", { name: "Alpha" });
    fireEvent.click(screen.getByRole("button", { name: "开始协作" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("请输入协作任务");

    fireEvent.change(screen.getByLabelText("协作任务"), {
      target: { value: "任务" },
    });
    fireEvent.click(screen.getByRole("button", { name: "开始协作" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "请为每个阶段选择后端",
    );
    expect(runMock).not.toHaveBeenCalled();
  });

  it("saves the current binding as a reusable custom template", async () => {
    render(<CollaborationDialog open onClose={() => {}} />);
    await screen.findAllByRole("option", { name: "Alpha" });
    fireEvent.change(screen.getByLabelText("计划 后端"), {
      target: { value: "alpha" },
    });
    fireEvent.change(screen.getByLabelText("另存为模板名称"), {
      target: { value: "团队三阶段" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存为模板" }));
    expect(await screen.findByRole("status")).toHaveTextContent("模板已保存");
    expect(loadTemplates().some((item) => item.name === "团队三阶段")).toBe(true);
  });
});
