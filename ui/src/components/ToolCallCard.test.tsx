import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ToolCallCard } from "./ToolCallCard";
import { setFeatureEnabled } from "../features";
import {
  registerToolResultExtension,
  TOOL_RESULT_BEFORE_OUTPUT,
} from "../extensionPoints/toolResults";
import { setToolCallTitlesEnabled } from "../preferences";

describe("ToolCallCard", () => {
  afterEach(() => {
    cleanup();
    setToolCallTitlesEnabled(true);
    window.localStorage.clear();
  });

  it("passes tool metadata to result extensions", () => {
    let seen: unknown;
    const dispose = registerToolResultExtension({
      id: "test.meta",
      point: TOOL_RESULT_BEFORE_OUTPUT,
      priority: 1000,
      value: {
        canRender: () => true,
        render: (props) => {
          seen = props.meta;
          return <div>meta extension</div>;
        },
      },
    });

    render(
      <ToolCallCard
        title="shell"
        status="completed"
        meta={{ custom: { a: 1 } }}
      />,
    );

    expect(seen).toEqual({ custom: { a: 1 } });
    expect(screen.getByText("meta extension")).toBeInTheDocument();
    dispose();
  });

  it("hides the preview action when the feature is off", () => {
    setFeatureEnabled("Preview", false);
    render(
      <ToolCallCard
        title="dev server"
        status="completed"
        output="ready at http://localhost:5173"
        onPreview={() => {}}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "预览" }),
    ).not.toBeInTheDocument();
    setFeatureEnabled("Preview", true);
  });

  it("hides subagent tasks when the feature is off", () => {
    setFeatureEnabled("SubagentTasks", false);
    render(
      <ToolCallCard
        title="subagent · tasks"
        status="in_progress"
        subagent={{
          state: "running",
          total: 1,
          running: 1,
          completed: 0,
          failed: 0,
          tasks: [{ id: "a", name: "scan", status: "running" }],
        }}
      />,
    );

    expect(screen.queryByText("子代理任务")).not.toBeInTheDocument();
    setFeatureEnabled("SubagentTasks", true);
  });

  it("offers switching to approve mode when auto denied", () => {
    const onSwitchToApprove = vi.fn();
    render(
      <ToolCallCard
        title="shell · node calc.test.js"
        status="failed"
        output="Command policy requires approval, but auto mode cannot prompt; switch to approve mode or add an allow rule (rule: node)"
        onSwitchToApprove={onSwitchToApprove}
      />,
    );

    const hint = screen.getByText(/当前是 auto 模式/);
    expect(hint).toBeInTheDocument();
    expect(hint.closest("details")?.open).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "切换到审批模式" }));
    expect(onSwitchToApprove).toHaveBeenCalled();
  });

  it("renders subagent task progress", () => {
    render(
      <ToolCallCard
        title="subagent · tasks"
        status="in_progress"
        subagent={{
          state: "running",
          total: 2,
          running: 1,
          completed: 1,
          failed: 0,
          tasks: [
            {
              id: "a",
              name: "scan repo",
              status: "completed",
              durationSecs: 1.2,
            },
            {
              id: "b",
              name: "write docs",
              status: "running",
              output: "drafting",
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("子代理任务")).toBeInTheDocument();
    expect(screen.getByText("scan repo")).toBeInTheDocument();
    expect(screen.getByText("write docs")).toBeInTheDocument();
    expect(screen.getAllByText("1/2 完成").length).toBeGreaterThan(0);
    expect(screen.getByText("drafting")).toBeInTheDocument();
  });

  it("shows expandable output for a subagent task", () => {
    render(
      <ToolCallCard
        title="subagent · tasks"
        status="in_progress"
        subagent={{
          state: "running",
          total: 1,
          running: 1,
          completed: 0,
          failed: 0,
          tasks: [
            {
              id: "a",
              name: "scan",
              status: "running",
              output: "first line\nsecond line",
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("查看输出")).toBeInTheDocument();
    expect(screen.getByText(/first line/)).toBeInTheDocument();
  });

  it("shows a structured outcome label", () => {    render(
      <ToolCallCard
        title="shell · git push"
        status="failed"
        output="Command policy forbids this command"
        outcome={{ code: "policy_denied", source: "command_policy" }}
      />,
    );

    expect(screen.getByText("策略拒绝")).toBeInTheDocument();
  });

  it("copies the tool output", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(
      <ToolCallCard
        title="shell · ls"
        status="completed"
        output={"file-a\nfile-b"}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "复制输出" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("file-a\nfile-b"),
    );
    expect(await screen.findByText("已复制")).toBeInTheDocument();
  });

  it("expands and collapses a long tool output", () => {
    const output = Array.from({ length: 40 }, (_, index) => `row ${index}`).join(
      "\n",
    );
    const { container } = render(
      <ToolCallCard title="shell · ls" status="completed" output={output} />,
    );

    const pre = container.querySelector("pre");
    expect(pre).toHaveClass("max-h-64");
    fireEvent.click(screen.getByRole("button", { name: "显示全部" }));
    expect(pre).not.toHaveClass("max-h-64");
    fireEvent.click(screen.getByRole("button", { name: "收起" }));
    expect(pre).toHaveClass("max-h-64");
  });

  it("does not show the hint for other failures", () => {
    render(
      <ToolCallCard
        title="shell · node calc.test.js"
        status="failed"
        output="Command exited with code 1"
      />,
    );

    expect(screen.queryByText(/当前是 auto 模式/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "切换到审批模式" }),
    ).not.toBeInTheDocument();
  });

  it("offers a preview when the output mentions a local server", () => {
    const onPreview = vi.fn();
    render(
      <ToolCallCard
        title="shell · npm run dev"
        status="completed"
        output="ready at http://localhost:5173/"
        onPreview={onPreview}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "预览" }));

    expect(onPreview).toHaveBeenCalledWith(5173);
  });

  it("hides the preview without a local URL", () => {
    const onPreview = vi.fn();
    render(
      <ToolCallCard
        title="shell"
        status="completed"
        output="ok"
        onPreview={onPreview}
      />,
    );

    expect(screen.queryByRole("button", { name: "预览" })).toBeNull();
  });

  it("shows the readable title and keeps the raw command", () => {
    render(
      <ToolCallCard
        title="运行单元测试"
        status="completed"
        rawInput={{ command: "npm test -- --watch=false" }}
        output="ok"
      />,
    );

    expect(screen.getByText("运行单元测试")).toBeInTheDocument();
    expect(screen.getByText("原始调用")).toBeInTheDocument();
    expect(
      screen.getByText("npm test -- --watch=false"),
    ).toBeInTheDocument();
  });

  it("offers to always allow the tool", () => {
    const onAlwaysAllow = vi.fn();
    render(
      <ToolCallCard
        title="shell · ls"
        status="pending"
        onAlwaysAllow={onAlwaysAllow}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "始终允许此工具" }));

    expect(onAlwaysAllow).toHaveBeenCalledTimes(1);
  });

  it("offers to always allow while the tool is still running", () => {
    const onAlwaysAllow = vi.fn();
    render(
      <ToolCallCard
        title="shell · ls"
        status="in_progress"
        onAlwaysAllow={onAlwaysAllow}
      />,
    );

    expect(
      screen.getByRole("button", { name: "始终允许此工具" }),
    ).toBeInTheDocument();
  });

  it.each(["completed", "failed"])(
    "hides always-allow once the tool is %s",
    (status) => {
      render(
        <ToolCallCard
          title="shell · ls"
          status={status}
          onAlwaysAllow={() => {}}
        />,
      );

      expect(
        screen.queryByRole("button", { name: "始终允许此工具" }),
      ).not.toBeInTheDocument();
    },
  );

  it("shows a Chinese summary built from the ACP tool kind", () => {
    render(
      <ToolCallCard
        title="Read File"
        status="completed"
        toolKind="read"
        rawInput={{ file_path: "src/index.ts" }}
      />,
    );

    expect(screen.getByText("读取 src/index.ts")).toBeInTheDocument();
    expect(screen.queryByText("Read File")).not.toBeInTheDocument();
  });

  it("localizes goose tools from their raw tool name", () => {
    render(
      <ToolCallCard
        title="reading index.rs source sections"
        status="completed"
        toolName="developer__read_file"
        rawInput={{ path: "src/index.rs" }}
      />,
    );

    expect(screen.getByText("读取 src/index.rs")).toBeInTheDocument();
  });

  it("keeps the original title when readable tool titles are disabled", () => {
    setToolCallTitlesEnabled(false);
    render(
      <ToolCallCard
        title="Read File"
        status="completed"
        toolKind="read"
        rawInput={{ file_path: "src/index.ts" }}
      />,
    );

    expect(screen.getByText("Read File")).toBeInTheDocument();
  });

  it("hands the original title to result extensions", () => {
    let seenTitle = "";
    const dispose = registerToolResultExtension({
      id: "test.title",
      point: TOOL_RESULT_BEFORE_OUTPUT,
      priority: 1000,
      value: {
        canRender: () => true,
        render: (props) => {
          seenTitle = props.title;
          return <div>title extension</div>;
        },
      },
    });

    render(
      <ToolCallCard
        title="Read File"
        status="completed"
        toolKind="read"
        rawInput={{ file_path: "src/index.ts" }}
      />,
    );

    expect(seenTitle).toBe("Read File");
    expect(screen.getByText("读取 src/index.ts")).toBeInTheDocument();
    dispose();
  });
});
