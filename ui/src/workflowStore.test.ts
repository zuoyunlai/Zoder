import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  hydrateWorkflowRuns,
  latestRun,
  loadRuns,
  loadWorkflows,
  removeRun,
  removeWorkflow,
  resetWorkflowRunsCache,
  saveRun,
  saveWorkflow,
  WORKFLOWS_KEY,
} from "./workflowStore";
import { startRun, type WorkflowDefinition } from "./workflows";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

const workflow: WorkflowDefinition = {
  id: "review",
  title: "审查",
  inputs: {},
  steps: [{ id: "one", type: "prompt", text: "hello" }],
};

describe("workflow store", () => {
  beforeEach(() => {
    localStorage.clear();
    resetWorkflowRunsCache();
    invokeMock.mockReset();
    invokeMock.mockImplementation(() => Promise.resolve("null"));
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
    const second = { ...first, id: "run-2", updatedAt: "2099-01-01T00:00:00Z" };
    saveRun(first);
    saveRun(second);

    expect(loadRuns()).toHaveLength(2);
    expect(latestRun("review")?.id).toBe("run-2");

    removeRun("run-2");
    expect(latestRun("review")?.id).toBe(first.id);
  });

  it("hydrates runs from app data", async () => {
    const run = startRun(workflow, {});
    invokeMock.mockResolvedValueOnce(JSON.stringify([run]));

    await hydrateWorkflowRuns();

    expect(loadRuns()).toEqual([run]);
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
