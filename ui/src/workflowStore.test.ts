import { beforeEach, describe, expect, it } from "vitest";
import {
  latestRun,
  loadRuns,
  loadWorkflows,
  removeRun,
  removeWorkflow,
  saveRun,
  saveWorkflow,
  WORKFLOWS_KEY,
} from "./workflowStore";
import { startRun, type WorkflowDefinition } from "./workflows";

const workflow: WorkflowDefinition = {
  id: "review",
  title: "审查",
  inputs: {},
  steps: [{ id: "one", type: "prompt", text: "hello" }],
};

describe("workflow store", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("upserts and removes workflows", () => {
    saveWorkflow(workflow);
    saveWorkflow({ ...workflow, title: "更新" });
    expect(loadWorkflows()).toEqual([{ ...workflow, title: "更新" }]);

    removeWorkflow("review");
    expect(loadWorkflows()).toEqual([]);
  });

  it("stores runs and returns the latest one", () => {
    const first = startRun(workflow, {});
    const second = { ...first, id: "run-2", updatedAt: "2026-12-09T00:00:00Z" };
    saveRun(first);
    saveRun(second);

    expect(loadRuns()).toHaveLength(2);
    expect(latestRun("review")?.id).toBe("run-2");

    removeRun("run-2");
    expect(latestRun("review")?.id).toBe(first.id);
  });

  it("ignores malformed storage", () => {
    localStorage.setItem(WORKFLOWS_KEY, "not json");
    expect(loadWorkflows()).toEqual([]);
    localStorage.setItem(
      WORKFLOWS_KEY,
      JSON.stringify([{ id: "x", title: "X", steps: [] }]),
    );
    expect(loadWorkflows()).toEqual([]);
  });
});
