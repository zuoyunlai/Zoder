import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WorkflowSettings } from "./WorkflowSettings";

const { storeState } = vi.hoisted(() => ({
  storeState: {
    send: vi.fn(),
    status: "idle",
    currentId: "session-1" as string | null,
  },
}));

vi.mock("../../state/store", () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}));

const yaml = `id: review
title: 代码审查
inputs:
  path: string
steps:
  - id: read
    type: prompt
    text: 审查 {{ inputs.path }}
  - id: ask
    type: gate
    text: 是否应用修改？
  - id: finish
    type: command
    text: /review done
`;

function open() {
  render(<WorkflowSettings />);
  fireEvent.change(screen.getByLabelText("工作流内容"), {
    target: { value: yaml },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存工作流" }));
}

describe("WorkflowSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    storeState.send.mockReset();
    storeState.send.mockResolvedValue(undefined);
    storeState.status = "idle";
    storeState.currentId = "session-1";
  });

  afterEach(cleanup);

  it("imports a workflow and runs it step by step", async () => {
    open();

    expect(await screen.findByLabelText("选择工作流")).toHaveValue("review");
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    fireEvent.click(screen.getByRole("button", { name: "开始运行" }));

    expect(await screen.findByText("审查 src")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "完成此步" }));
    expect(await screen.findByText("是否应用修改？")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "批准" }));
    expect(await screen.findByText("/review done")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "完成此步" }));
    expect(await screen.findByText("本次运行已结束。")).toBeInTheDocument();
  });

  it("pauses and resumes a run", async () => {
    open();
    await screen.findByLabelText("选择工作流");
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    fireEvent.click(screen.getByRole("button", { name: "开始运行" }));

    fireEvent.click(screen.getByRole("button", { name: "暂停" }));
    expect(await screen.findByText(/已暂停/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "继续" }));
    expect(await screen.findByText(/运行中/)).toBeInTheDocument();
  });

  it("copies the current step", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    open();
    await screen.findByLabelText("选择工作流");
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    fireEvent.click(screen.getByRole("button", { name: "开始运行" }));

    fireEvent.click(screen.getByRole("button", { name: "复制步骤" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("审查 src"));
  });

  it("restores the latest run after remount", async () => {
    open();
    await screen.findByLabelText("选择工作流");
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    fireEvent.click(screen.getByRole("button", { name: "开始运行" }));
    fireEvent.click(screen.getByRole("button", { name: "暂停" }));
    expect(await screen.findByText(/已暂停/)).toBeInTheDocument();

    cleanup();
    render(<WorkflowSettings />);
    expect(await screen.findByText(/已暂停/)).toBeInTheDocument();
  });

  it("sends the current step to the active chat", async () => {
    open();
    await screen.findByLabelText("选择工作流");
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    fireEvent.click(screen.getByRole("button", { name: "开始运行" }));
    fireEvent.click(screen.getByRole("button", { name: "在聊天中执行" }));

    await vi.waitFor(() =>
      expect(storeState.send).toHaveBeenCalledWith("审查 src"),
    );
  });

  it("reports parse errors", async () => {
    render(<WorkflowSettings />);
    fireEvent.change(screen.getByLabelText("工作流内容"), {
      target: { value: "not a workflow" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存工作流" }));

    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
});
