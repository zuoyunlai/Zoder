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
const WEEKDAY_KEYS = [
  "每周日",
  "每周一",
  "每周二",
  "每周三",
  "每周四",
  "每周五",
  "每周六",
] as const;

export type Translate = (
  text: string,
  params?: Record<string, string | number>,
) => string;

function inRange(value: string, min: number, max: number): boolean {
  if (!/^\d{1,2}$/.test(value)) return false;
  const number = Number(value);
  return number >= min && number <= max;
}

export function describeCron(cron: string, t: Translate): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return "";
  const [minute, hour, dom, month, dow] = parts;
  if (month !== "*") return "";

  if (minute === "*" && hour === "*" && dom === "*" && dow === "*") {
    return t("每分钟");
  }
  const step = /^\*\/(\d{1,2})$/.exec(minute);
  if (step && hour === "*" && dom === "*" && dow === "*") {
    const count = Number(step[1]);
    return count >= 1 && count <= 59 ? t("每 {count} 分钟", { count }) : "";
  }
  if (!inRange(minute, 0, 59)) return "";
  if (hour === "*") {
    if (dom !== "*" || dow !== "*") return "";
    const value = Number(minute);
    return value === 0
      ? t("每小时")
      : t("每小时第 {minute} 分钟", { minute: value });
  }
  if (!inRange(hour, 0, 23)) return "";

  const time = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  if (dom === "*" && dow === "*") return t("每天 {time}", { time });
  if (dom === "*" && dow === "1-5") return t("工作日 {time}", { time });
  if (dom === "*" && /^[0-7]$/.test(dow)) {
    return t("{day} {time}", {
      day: t(WEEKDAY_KEYS[Number(dow) % 7]),
      time,
    });
  }
  if (dow === "*" && inRange(dom, 1, 31)) {
    return t("每月 {day} 日 {time}", { day: Number(dom), time });
  }
  return "";
}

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
