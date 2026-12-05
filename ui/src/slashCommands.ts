import type { Language } from "./i18n";

export interface SlashCommand {
  name: string;
  description: string;
  inputHint?: string | null;
}

const BUILTIN_ZH: Record<string, string> = {
  prompts: "列出可用提示词，可按扩展过滤",
  prompt: "执行提示词，或用 --info 查看详情",
  compact: "压缩会话历史",
  clear: "清空会话历史",
  skills: "列出已安装的技能与其他可用来源",
  doctor: "检查 Zoder 配置是否正常",
  goal: "设定完成前必须达成的目标，用 /goal off 清除",
  grind: "设定持续追求的目标，直到达到最大轮数，用 /grind off 清除",
  status: "显示会话状态：会话 ID、模型、提供商、模式和 token 用量",
};

export function localizedCommandDescription(
  command: SlashCommand,
  language: Language,
): string {
  if (language === "zh") {
    const translated = BUILTIN_ZH[command.name];
    if (translated) return translated;
  }
  return command.description;
}

