import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SubagentProgress, TranscriptItem } from "../acp/transcript";
import { SubagentPanel } from "./SubagentPanel";
import { setFeatureEnabled } from "../features";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: () => true,
}));

const progress: SubagentProgress = {
  state: "running",
  total: 2,
  running: 1,
  completed: 1,
  failed: 0,
  tasks: [
    { id: "a", name: "scan repo", status: "completed", durationSecs: 1.2 },
    { id: "b", name: "write docs", status: "running", output: "drafting" },
  ],
};

const items: TranscriptItem[] = [
  {
    kind: "tool",
    id: "item-1",
    toolCallId: "t1",
    title: "subagent · tasks",
    status: "in_progress",
    subagent: progress,
  },
];

describe("SubagentPanel", () => {
  afterEach(() => {
    cleanup();
    invokeMock.mockReset();
    setFeatureEnabled("SubagentTasks", true);
  });

  it("lists subagent runs and reveals the matching tool card", () => {
    const onReveal = vi.fn();
    render(<SubagentPanel items={items} onReveal={onReveal} />);

    expect(screen.getByText(/子代理运行/)).toBeInTheDocument();
    expect(screen.getByText(/1\/2 完成/)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "subagent · tasks" }),
    );
    expect(onReveal).toHaveBeenCalledWith("item-1");

    expect(screen.getByText("scan repo")).toBeInTheDocument();
    expect(screen.getByText("write docs")).toBeInTheDocument();
    expect(screen.getByText("drafting")).toBeInTheDocument();
  });

  it("hides when the feature is disabled or there are no runs", () => {
    setFeatureEnabled("SubagentTasks", false);
    const disabled = render(<SubagentPanel items={items} />);
    expect(screen.queryByText(/子代理运行/)).not.toBeInTheDocument();
    disabled.unmount();

    setFeatureEnabled("SubagentTasks", true);
    render(<SubagentPanel items={[]} />);
    expect(screen.queryByText(/子代理运行/)).not.toBeInTheDocument();
  });

  it("shows ledger tasks beside subagent progress", async () => {
    invokeMock.mockResolvedValue(
      JSON.stringify({
        version: 1,
        tasks: [
          { id: "1", title: "Ledger task", status: "done", review: "clean" },
        ],
      }),
    );

    render(
      <SubagentPanel items={items} workspace={"G:\\work"} revision={1} />,
    );

    expect(await screen.findByText("Ledger task")).toBeInTheDocument();
    expect(screen.getByText(/通过/)).toBeInTheDocument();
  });

  it("labels a ledger-only panel as SDD tasks", async () => {
    invokeMock.mockResolvedValue(
      JSON.stringify({
        version: 1,
        tasks: [{ id: "1", title: "Ledger task", status: "done" }],
      }),
    );

    render(
      <SubagentPanel items={[]} workspace={"G:\\work"} revision={1} />,
    );

    expect(await screen.findByText("SDD 任务")).toBeInTheDocument();
    expect(screen.queryByText(/子代理运行/)).not.toBeInTheDocument();
  });
});
