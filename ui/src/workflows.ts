export type WorkflowStepType = "prompt" | "command" | "gate";

export interface WorkflowStep {
  id: string;
  type: WorkflowStepType;
  title?: string;
  text: string;
}

export interface WorkflowDefinition {
  id: string;
  title: string;
  description?: string;
  inputs: Record<string, string>;
  steps: WorkflowStep[];
}

export type WorkflowRunStatus =
  | "running"
  | "paused"
  | "completed"
  | "cancelled";

export interface WorkflowRun {
  id: string;
  workflowId: string;
  status: WorkflowRunStatus;
  stepIndex: number;
  inputs: Record<string, string>;
  outputs: Record<string, string>;
  startedAt: string;
  updatedAt: string;
}

const STEP_TYPES: WorkflowStepType[] = ["prompt", "command", "gate"];
const INPUT_REFERENCE = /\{\{\s*inputs\.([A-Za-z0-9_-]+)\s*\}\}/g;

function scalar(raw: string): string {
  const value = raw.trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function splitPair(line: string, lineNumber: number): [string, string] {
  const index = line.indexOf(":");
  if (index <= 0) {
    throw new Error(`无法解析第 ${lineNumber} 行：${line}`);
  }
  return [line.slice(0, index).trim(), scalar(line.slice(index + 1))];
}

function validate(
  value: unknown,
  source: string,
): WorkflowDefinition {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${source} 必须是对象`);
  }
  const record = value as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  const title = typeof record.title === "string" ? record.title.trim() : "";
  if (!id) throw new Error(`${source} 缺少 id`);
  if (!title) throw new Error(`${source} 缺少 title`);
  if (!Array.isArray(record.steps) || record.steps.length === 0) {
    throw new Error(`${source} 至少需要一个步骤`);
  }

  const inputs: Record<string, string> = {};
  if (record.inputs && typeof record.inputs === "object" && !Array.isArray(record.inputs)) {
    for (const [key, raw] of Object.entries(record.inputs as Record<string, unknown>)) {
      if (!key.trim()) continue;
      inputs[key.trim()] = typeof raw === "string" ? raw : String(raw ?? "");
    }
  }

  const seen = new Set<string>();
  const steps: WorkflowStep[] = [];
  for (const [index, rawStep] of record.steps.entries()) {
    if (!rawStep || typeof rawStep !== "object" || Array.isArray(rawStep)) {
      throw new Error(`步骤 ${index + 1} 必须是对象`);
    }
    const step = rawStep as Record<string, unknown>;
    const stepId = typeof step.id === "string" ? step.id.trim() : "";
    const type = step.type;
    const text = typeof step.text === "string" ? step.text : "";
    if (!stepId) throw new Error(`步骤 ${index + 1} 缺少 id`);
    if (seen.has(stepId)) throw new Error(`步骤 id 重复：${stepId}`);
    if (!STEP_TYPES.includes(type as WorkflowStepType)) {
      throw new Error(`步骤 ${stepId} 的 type 必须是 prompt、command 或 gate`);
    }
    if (!text.trim()) throw new Error(`步骤 ${stepId} 缺少 text`);
    seen.add(stepId);
    steps.push({
      id: stepId,
      type: type as WorkflowStepType,
      title: typeof step.title === "string" ? step.title : undefined,
      text,
    });
  }

  return {
    id,
    title,
    description:
      typeof record.description === "string" ? record.description : undefined,
    inputs,
    steps,
  };
}

function parseJson(text: string): WorkflowDefinition {
  try {
    return validate(JSON.parse(text), "工作流 JSON");
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`工作流 JSON 不是合法 JSON：${error.message}`);
    }
    throw error;
  }
}

function parseYaml(text: string): WorkflowDefinition {
  const root: Record<string, unknown> = {};
  const inputs: Record<string, string> = {};
  const steps: Array<Record<string, string>> = [];
  let section: "root" | "inputs" | "steps" = "root";
  let current: Record<string, string> | null = null;
  const lines = text.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();

    if (indent === 0) {
      const [key, value] = splitPair(line, index + 1);
      if (key === "inputs") {
        section = "inputs";
        current = null;
        continue;
      }
      if (key === "steps") {
        section = "steps";
        current = null;
        continue;
      }
      section = "root";
      root[key] = value;
      continue;
    }

    if (section === "inputs") {
      const [key, value] = splitPair(line, index + 1);
      inputs[key] = value;
      continue;
    }

    if (section === "steps") {
      if (line.startsWith("-")) {
        if (current) steps.push(current);
        current = {};
        const rest = line.slice(1).trim();
        if (rest) {
          const [key, value] = splitPair(rest, index + 1);
          current[key] = value;
        }
      } else if (current) {
        const [key, value] = splitPair(line, index + 1);
        current[key] = value;
      }
    }
  }
  if (current) steps.push(current);

  return validate({ ...root, inputs, steps }, "工作流 YAML");
}

export function parseWorkflow(text: string): WorkflowDefinition {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("工作流内容不能为空");
  if (trimmed.startsWith("{")) return parseJson(trimmed);
  if (trimmed.startsWith("[")) {
    throw new Error("工作流必须是对象，不能是数组");
  }
  return parseYaml(trimmed);
}

export function requiredInputs(workflow: WorkflowDefinition): string[] {
  const names = new Set<string>();
  for (const step of workflow.steps) {
    for (const match of step.text.matchAll(INPUT_REFERENCE)) {
      names.add(match[1]);
    }
  }
  return [...names];
}

export function interpolate(
  text: string,
  inputs: Record<string, string>,
): string {
  return text.replace(INPUT_REFERENCE, (placeholder, key: string) => {
    const value = inputs[key];
    return value === undefined || value === "" ? placeholder : value;
  });
}

function now(): string {
  return new Date().toISOString();
}

export function startRun(
  workflow: WorkflowDefinition,
  inputs: Record<string, string>,
): WorkflowRun {
  const missing = requiredInputs(workflow).filter(
    (key) => !(inputs[key] ?? "").trim(),
  );
  if (missing.length > 0) {
    throw new Error(`缺少输入：${missing.join("、")}`);
  }
  const timestamp = now();
  return {
    id: `run-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    workflowId: workflow.id,
    status: "running",
    stepIndex: 0,
    inputs: { ...inputs },
    outputs: {},
    startedAt: timestamp,
    updatedAt: timestamp,
  };
}

export function currentStep(
  workflow: WorkflowDefinition,
  run: WorkflowRun,
): WorkflowStep | null {
  if (run.status !== "running" && run.status !== "paused") return null;
  return workflow.steps[run.stepIndex] ?? null;
}

export function stepText(
  workflow: WorkflowDefinition,
  run: WorkflowRun,
): string {
  const step = currentStep(workflow, run);
  return step ? interpolate(step.text, run.inputs) : "";
}

export function advanceRun(
  workflow: WorkflowDefinition,
  run: WorkflowRun,
  decision?: "approve" | "reject",
  output?: string,
): WorkflowRun {
  if (run.status !== "running") {
    throw new Error("只有运行中的工作流可以前进");
  }
  const step = workflow.steps[run.stepIndex];
  if (!step) throw new Error("工作流没有当前步骤");
  if (step.type === "gate") {
    if (decision === "reject") {
      return { ...run, status: "cancelled", updatedAt: now() };
    }
    if (decision !== "approve") {
      throw new Error("gate 步骤需要 approve 或 reject");
    }
  }
  const outputs = { ...run.outputs };
  if (output !== undefined && output.trim()) {
    outputs[step.id] = output;
  }
  const nextIndex = run.stepIndex + 1;
  const completed = nextIndex >= workflow.steps.length;
  return {
    ...run,
    status: completed ? "completed" : "running",
    stepIndex: nextIndex,
    outputs,
    updatedAt: now(),
  };
}

export function pauseRun(run: WorkflowRun): WorkflowRun {
  if (run.status !== "running") return run;
  return { ...run, status: "paused", updatedAt: now() };
}

export function resumeRun(run: WorkflowRun): WorkflowRun {
  if (run.status !== "paused") return run;
  return { ...run, status: "running", updatedAt: now() };
}

export function cancelRun(run: WorkflowRun): WorkflowRun {
  if (run.status === "completed" || run.status === "cancelled") return run;
  return { ...run, status: "cancelled", updatedAt: now() };
}
