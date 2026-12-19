import { describe, expect, it } from "vitest";
import { planFanout } from "./fanout";

describe("planFanout", () => {
  it("creates one thread and independent worktree per backend by default", () => {
    const plan = planFanout({
      backends: [
        { backendId: "claude", name: "Claude", model: "sonnet" },
        { backendId: "codex", name: "Codex", model: "gpt-5" },
        { backendId: "claude", name: "Claude" },
      ],
      workspace: "C:\\work\\",
      fanoutId: "run1",
    });
    expect(plan.lanes).toHaveLength(2);
    expect(plan.sharedWarning).toBeUndefined();
    expect(plan.lanes[0]).toMatchObject({
      backendId: "claude",
      model: "sonnet",
      threadId: "fanout-run1-claude",
      workspace: "C:\\work/.worktrees/zoder-claude-run1",
      isolation: {
        kind: "worktree",
        path: "C:\\work/.worktrees/zoder-claude-run1",
        branch: "zoder/fanout-claude-run1",
      },
    });
    expect(plan.lanes[0].workspace).not.toBe(plan.lanes[1].workspace);
    expect(plan.threads.map((t) => t.isolation)).toEqual(["worktree", "worktree"]);
  });

  it("shares the workspace only on explicit choice and warns about concurrency", () => {
    const plan = planFanout({
      backends: [
        { backendId: "claude", name: "Claude" },
        { backendId: "codex", name: "Codex" },
      ],
      workspace: "C:\\work",
      sharedWorkspace: true,
      fanoutId: "run2",
    });
    expect(plan.lanes.every((lane) => lane.isolation.kind === "shared")).toBe(true);
    expect(plan.lanes.every((lane) => lane.workspace === "C:\\work")).toBe(true);
    expect(plan.sharedWarning).toContain("并发修改风险");
  });

  it("rejects empty backend selection and missing workspace", () => {
    expect(() => planFanout({ backends: [], workspace: "C:\\work" })).toThrow();
    expect(() =>
      planFanout({ backends: [{ backendId: "claude", name: "Claude" }], workspace: " " }),
    ).toThrow();
  });
});
