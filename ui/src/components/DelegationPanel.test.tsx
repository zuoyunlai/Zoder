import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DelegationPanel } from "./DelegationPanel";

afterEach(cleanup);

const threads = [
  { threadId: "p1", backendId: "claude", title: "Parent" },
  { threadId: "c1", backendId: "codex", title: "Child worker", parentThreadId: "p1" },
  { threadId: "g1", backendId: "codex", title: "Grandchild", parentThreadId: "c1" },
];
const tasks = [
  { taskId: "t1", parentThreadId: "p1", status: "dispatched" },
  { taskId: "t2", parentThreadId: "c1", status: "blocked", blockedReason: "unverifiable" },
];
const dispatches = [
  { dispatchId: "d1", taskId: "t1", backendId: "codex", threadId: "c1", attempt: 1 },
  { dispatchId: "d2", taskId: "t2", backendId: "codex", threadId: "g1", attempt: 2, outcome: "succeeded" as const },
];
const asks = [
  { messageId: "m1", threadId: "c1", body: "Which branch?" },
];
const gates = [
  { gateId: "gate1", taskId: "t1", question: "Deploy now?", options: ["yes", "no"] },
];

describe("DelegationPanel (P3 T043)", () => {
  it("shows lineage with task/dispatch status, read-only child label and asks with child name", () => {
    render(
      <DelegationPanel
        rootThreadId="p1"
        threads={threads}
        tasks={tasks}
        dispatches={dispatches}
        asks={asks}
        gates={gates}
      />,
    );
    expect(screen.getByText("Parent")).toBeTruthy();
    expect(screen.getByText("Child worker")).toBeTruthy();
    expect(screen.getByText("Grandchild")).toBeTruthy();
    expect(screen.getAllByText("子线程（只读）").length).toBe(2);
    expect(screen.getAllByText(/dispatched/).length).toBeGreaterThan(0);
    expect(screen.getByText(/unverifiable/)).toBeTruthy();
    expect(screen.getByText("来自子线程：Child worker")).toBeTruthy();
    expect(screen.getByText("Which branch?")).toBeTruthy();
  });

  it("cascades stop to children first and locks the first gate answer", () => {
    const onStop = vi.fn();
    render(
      <DelegationPanel
        rootThreadId="p1"
        threads={threads}
        tasks={tasks}
        dispatches={dispatches}
        asks={[]}
        gates={gates}
        onStopCascade={onStop}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "停止父线程并级联停止子线程" }));
    expect(onStop).toHaveBeenCalledWith(["g1", "c1", "p1"]);
    fireEvent.click(screen.getByRole("button", { name: "yes" }));
    expect(screen.getByText("已决定：yes")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "no" })).toBeNull();
  });

  it("submits an answer for a pending child ask", () => {
    const onAnswerAsk = vi.fn();
    render(
      <DelegationPanel
        rootThreadId="p1"
        threads={threads}
        tasks={tasks}
        dispatches={dispatches}
        asks={asks}
        gates={[]}
        onAnswerAsk={onAnswerAsk}
      />,
    );
    fireEvent.change(screen.getByLabelText("回答子线程问题"), {
      target: { value: "feature" },
    });
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    expect(onAnswerAsk).toHaveBeenCalledWith(asks[0], "feature");
  });
});
