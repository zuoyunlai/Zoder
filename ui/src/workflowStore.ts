import { invoke } from "@tauri-apps/api/core";
import type { WorkflowDefinition, WorkflowRun } from "./workflows";

export const WORKFLOWS_KEY = "zoder.workflows.v1";
export const WORKFLOW_RUNS_KEY = "zoder.workflowRuns.v1";
const MAX_RUNS = 50;
const STORE_NAME = "workflow-runs";

let runCache: WorkflowRun[] | null = null;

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

function readLocalRuns(): WorkflowRun[] {
  return readArray(WORKFLOW_RUNS_KEY).filter(isRun);
}

function persistBackend(runs: WorkflowRun[]): void {
  void invoke("write_app_store", {
    name: STORE_NAME,
    content: JSON.stringify(runs),
  }).catch(() => {
    // The localStorage mirror remains available if app-data write fails.
  });
}

export async function hydrateWorkflowRuns(): Promise<void> {
  try {
    const text = await invoke<string>("read_app_store", { name: STORE_NAME });
    const parsed: unknown = JSON.parse(text);
    const runs = Array.isArray(parsed) ? parsed.filter(isRun) : [];
    if (runs.length > 0) {
      runCache = runs;
      write(WORKFLOW_RUNS_KEY, runs);
      return;
    }
    const local = readLocalRuns();
    runCache = local;
    if (local.length > 0) persistBackend(local);
  } catch {
    runCache = readLocalRuns();
  }
}

export function resetWorkflowRunsCache(): void {
  runCache = null;
}

export function loadWorkflows(): WorkflowDefinition[] {
  return readArray(WORKFLOWS_KEY).filter(isWorkflow);
}

export function saveWorkflow(workflow: WorkflowDefinition): void {
  const existing = loadWorkflows().find((item) => item.id === workflow.id);
  const hasActiveRun = loadRuns().some(
    (run) =>
      run.workflowId === workflow.id &&
      (run.status === "running" || run.status === "paused"),
  );
  if (
    existing &&
    hasActiveRun &&
    JSON.stringify(existing) !== JSON.stringify(workflow)
  ) {
    throw new Error("该工作流存在未结束的运行，请先完成或取消后再替换");
  }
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
  return runCache ?? readLocalRuns();
}

function saveRuns(runs: WorkflowRun[]): void {
  runCache = runs;
  write(WORKFLOW_RUNS_KEY, runs);
  persistBackend(runs);
}

export function saveRun(run: WorkflowRun): void {
  const runs = loadRuns().filter((item) => item.id !== run.id);
  runs.push(run);
  saveRuns(runs.slice(-MAX_RUNS));
}

export function removeRun(id: string): void {
  saveRuns(loadRuns().filter((run) => run.id !== id));
}

export function clearRunsFor(workflowId: string): void {
  saveRuns(loadRuns().filter((run) => run.workflowId !== workflowId));
}

export function latestRun(workflowId: string): WorkflowRun | undefined {
  return loadRuns()
    .filter((run) => run.workflowId === workflowId)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
}
