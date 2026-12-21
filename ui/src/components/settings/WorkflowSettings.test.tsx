import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WorkflowSettings } from "./WorkflowSettings";

const { storeState, invokeMock } = vi.hoisted(() => ({
  storeState: {
    send: vi.fn(),
    status: "idle",
    currentId: "session-1" as string | null,
    backendStatus: { activeId: "alpha" } as { activeId?: string } | null,
  },
  invokeMock: vi.fn(),
}));

vi.mock("../../state/store", () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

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
  const view = render(<WorkflowSettings />);
  fireEvent.change(screen.getByLabelText("工作流内容"), {
    target: { value: yaml },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存工作流" }));
  return view;
}

async function waitForStart() {
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "开始运行" })).toBeEnabled(),
  );
}

describe("WorkflowSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue("null");
    storeState.send.mockReset();
    storeState.send.mockResolvedValue(undefined);
    storeState.status = "idle";
    storeState.currentId = "session-1";
    storeState.backendStatus = { activeId: "alpha" };
  });

  afterEach(cleanup);

  it("imports a workflow and runs it step by step", async () => {
    open();

    expect(await screen.findByLabelText("选择工作流")).toHaveValue("review");
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    await waitForStart();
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
    await waitForStart();
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    await waitForStart();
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
    await waitForStart();
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    await waitForStart();
    fireEvent.click(screen.getByRole("button", { name: "开始运行" }));

    fireEvent.click(screen.getByRole("button", { name: "复制步骤" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("审查 src"));
  });

  it("restores the latest run after remount", async () => {
    open();
    await screen.findByLabelText("选择工作流");
    await waitForStart();
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    await waitForStart();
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
    await waitForStart();
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    await waitForStart();
    fireEvent.click(screen.getByRole("button", { name: "开始运行" }));
    fireEvent.click(screen.getByRole("button", { name: "在聊天中执行" }));

    await vi.waitFor(() =>
      expect(storeState.send).toHaveBeenCalledWith("审查 src"),
    );
  });

  it("pauses auto-run when streaming transitions to connecting", async () => {
    const view = open();
    await screen.findByLabelText("选择工作流");
    await waitForStart();
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    await waitForStart();
    fireEvent.click(screen.getByRole("button", { name: "开始运行" }));
    fireEvent.click(screen.getByRole("button", { name: "自动运行到审批" }));
    expect(storeState.send).toHaveBeenCalledWith("审查 src");

    storeState.status = "streaming";
    view.rerender(<WorkflowSettings />);
    storeState.status = "connecting";
    view.rerender(<WorkflowSettings />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "本轮未正常完成，工作流已暂停",
    );
    expect(screen.getByText(/状态：已暂停/)).toBeInTheDocument();
    expect(screen.getByText("审查 src")).toBeInTheDocument();
    expect(storeState.send).toHaveBeenCalledTimes(1);
  });

  it("advances auto-run only after a ready completion on the same session", async () => {
    const view = open();
    await screen.findByLabelText("选择工作流");
    await waitForStart();
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    await waitForStart();
    fireEvent.click(screen.getByRole("button", { name: "开始运行" }));
    fireEvent.click(screen.getByRole("button", { name: "自动运行到审批" }));
    expect(storeState.send).toHaveBeenCalledWith("审查 src");

    storeState.status = "streaming";
    view.rerender(<WorkflowSettings />);
    storeState.status = "ready";
    view.rerender(<WorkflowSettings />);

    expect(await screen.findByText("是否应用修改？")).toBeInTheDocument();
    expect(storeState.send).toHaveBeenCalledTimes(1);
  });

  it("pauses auto-run when the backend changes during a step", async () => {
    const view = open();
    await screen.findByLabelText("选择工作流");
    await waitForStart();
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    await waitForStart();
    fireEvent.click(screen.getByRole("button", { name: "开始运行" }));
    fireEvent.click(screen.getByRole("button", { name: "自动运行到审批" }));

    storeState.status = "streaming";
    view.rerender(<WorkflowSettings />);
    storeState.backendStatus = { activeId: "beta" };
    view.rerender(<WorkflowSettings />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "会话已切换，工作流已暂停",
    );
    expect(screen.getByText(/状态：已暂停/)).toBeInTheDocument();
    expect(storeState.send).toHaveBeenCalledTimes(1);
  });

  it("refuses to replace a workflow definition while a run is active", async () => {
    open();
    await screen.findByLabelText("选择工作流");
    await waitForStart();
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    await waitForStart();
    fireEvent.click(screen.getByRole("button", { name: "开始运行" }));
    expect(await screen.findByText("审查 src")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("工作流内容"), {
      target: {
        value: yaml.replace("text: 审查 {{ inputs.path }}", "text: 替换后的步骤"),
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存工作流" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "该工作流存在未结束的运行，请先完成或取消后再替换",
    );
    expect(screen.getByText("审查 src")).toBeInTheDocument();
  });

  it("allows replacing a workflow after its run is cancelled", async () => {
    open();
    await screen.findByLabelText("选择工作流");
    await waitForStart();
    fireEvent.change(screen.getByLabelText("工作流输入 path"), {
      target: { value: "src" },
    });
    await waitForStart();
    fireEvent.click(screen.getByRole("button", { name: "开始运行" }));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    fireEvent.change(screen.getByLabelText("工作流内容"), {
      target: {
        value: yaml.replace("text: 审查 {{ inputs.path }}", "text: 替换后的步骤"),
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存工作流" }));

    expect(await screen.findByText("工作流已保存")).toBeInTheDocument();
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
