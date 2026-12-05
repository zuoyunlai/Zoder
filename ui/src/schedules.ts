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

const INVALID_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function scheduleNameError(name: string): string | null {
  if (!name) return "任务名称不能为空";
  if (INVALID_NAME_CHARS.test(name)) {
    return '任务名称不能包含 < > : " / \\ | ? * 或控制字符';
  }
  if (/[. ]$/.test(name)) return "任务名称不能以句点或空格结尾";
  if (RESERVED_NAME.test(name)) {
    return "任务名称不能使用 CON、PRN、AUX、NUL、COM1–COM9、LPT1–LPT9 等保留名称";
  }
  return null;
}

export function scheduleRecipe(input: CreateScheduleInput) {
  return {
    version: "1.0.0",
    title: input.id,
    description: "由 Zoder 创建的定时任务",
    prompt: input.prompt,
  };
}
