import { describe, expect, it } from "vitest";
import type { SubagentProgress, TranscriptItem } from "./acp/transcript";
import { subagentRuns, subagentTotals } from "./subagents";

const progress: SubagentProgress = {
  state: "running",
  total: 2,
  running: 1,
  completed: 1,
  failed: 0,
  tasks: [
    { id: "a", name: "scan", status: "completed" },
    { id: "b", name: "write", status: "running" },
  ],
};

const items: TranscriptItem[] = [
  { kind: "user", id: "u1", text: "run tasks" },
  {
    kind: "tool",
    id: "item-1",
    toolCallId: "t1",
    title: "subagent · tasks",
    status: "in_progress",
    subagent: progress,
  },
  {
    kind: "tool",
    id: "item-2",
    toolCallId: "t2",
    title: "shell",
    status: "completed",
  },
  {
    kind: "tool",
    id: "item-3",
    toolCallId: "t3",
    title: "subagent · second",
    status: "completed",
    subagent: { ...progress, state: "complete", failed: 1 },
  },
];

describe("subagent runs", () => {
  it("collects tool items that carry subagent progress", () => {
    const runs = subagentRuns(items);

    expect(runs.map((run) => run.itemId)).toEqual(["item-1", "item-3"]);
    expect(runs[0]).toMatchObject({
      toolCallId: "t1",
      title: "subagent · tasks",
      status: "in_progress",
      progress,
    });
  });

  it("totals tasks across runs", () => {
    expect(subagentTotals(subagentRuns(items))).toEqual({
      total: 4,
      completed: 2,
      failed: 1,
      running: 2,
    });
  });
});
