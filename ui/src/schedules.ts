export interface ScheduledJob {
  id: string;
  source: string;
  cron: string;
  lastRun?: string | null;
  currentlyRunning: boolean;
  paused: boolean;
  currentSessionId?: string | null;
  jobStartTime?: string | null;
}

export interface CreateScheduleInput {
  id: string;
  prompt: string;
  cron: string;
}

export interface RunScheduleResult {
  status: "completed" | "cancelled";
  sessionId?: string | null;
}

export function scheduleRecipe(input: CreateScheduleInput) {
  return {
    version: "1.0.0",
    title: input.id,
    description: "由 RustCode 创建的定时任务",
    prompt: input.prompt,
  };
}
