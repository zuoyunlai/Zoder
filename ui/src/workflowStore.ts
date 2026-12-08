import type { WorkflowDefinition, WorkflowRun } from "./workflows";

export const WORKFLOWS_KEY = "zoder.workflows.v1";
export const WORKFLOW_RUNS_KEY = "zoder.workflowRuns.v1";
const MAX_RUNS = 50;

function readArray(key: string): unknown[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A full or disabled localStorage must not block the workflow UI.
  }
}

function isWorkflow(value: unknown): value is WorkflowDefinition {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.title === "string" &&
    Array.isArray(record.steps) &&
    record.steps.length > 0
  );
}

function isRun(value: unknown): value is WorkflowRun {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.workflowId === "string" &&
    typeof record.status === "string" &&
    typeof record.stepIndex === "number"
  );
}

export function loadWorkflows(): WorkflowDefinition[] {
  return readArray(WORKFLOWS_KEY).filter(isWorkflow);
}

export function saveWorkflow(workflow: WorkflowDefinition): void {
  const workflows = loadWorkflows().filter((item) => item.id !== workflow.id);
  workflows.push(workflow);
  write(WORKFLOWS_KEY, workflows);
}

export function removeWorkflow(id: string): void {
  write(
    WORKFLOWS_KEY,
    loadWorkflows().filter((workflow) => workflow.id !== id),
  );
}

export function loadRuns(): WorkflowRun[] {
  return readArray(WORKFLOW_RUNS_KEY).filter(isRun);
}

export function saveRun(run: WorkflowRun): void {
  const runs = loadRuns().filter((item) => item.id !== run.id);
  runs.push(run);
  write(WORKFLOW_RUNS_KEY, runs.slice(-MAX_RUNS));
}

export function removeRun(id: string): void {
  write(
    WORKFLOW_RUNS_KEY,
    loadRuns().filter((run) => run.id !== id),
  );
}

export function clearRunsFor(workflowId: string): void {
  write(
    WORKFLOW_RUNS_KEY,
    loadRuns().filter((run) => run.workflowId !== workflowId),
  );
}

export function latestRun(workflowId: string): WorkflowRun | undefined {
  return loadRuns()
    .filter((run) => run.workflowId === workflowId)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
}
