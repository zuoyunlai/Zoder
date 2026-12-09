import type { Language } from "./i18n";

export interface SlashCommand {
  name: string;
  description: string;
  inputHint?: string | null;
}

export const LOCAL_SLASH_COMMANDS: SlashCommand[] = [
  { name: "help", description: "List available slash commands" },
  { name: "mode", description: "Switch the permission preset" },
  { name: "model", description: "Choose the model for this session" },
  { name: "new", description: "Start a new session" },
  {
    name: "side",
    description: "Ask a side question in a temporary chat",
  },
];

const LOCAL_COMMAND_NAMES = new Set(
  LOCAL_SLASH_COMMANDS.map((command) => command.name),
);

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
  help: "列出可用命令",
  mode: "切换权限预设",
  model: "选择本会话使用的模型",
  new: "新建会话",
  side: "在右侧开启临时侧边对话；/side 问题 可直接提问",
};

export function hasRemoteSlashCommands(commands: SlashCommand[]): boolean {
  return commands.some(
    (command) => !LOCAL_COMMAND_NAMES.has(command.name.toLowerCase()),
  );
}

export function mergeSlashCommands(commands: SlashCommand[]): SlashCommand[] {
  const reserved = new Set(LOCAL_COMMAND_NAMES);
  return [
    ...LOCAL_SLASH_COMMANDS,
    ...commands.filter(
      (command) => !reserved.has(command.name.toLowerCase()),
    ),
  ];
}

export function localizedCommandDescription(
  command: SlashCommand,
  language: Language,
): string {
  if (language === "zh") {
    const translated = BUILTIN_ZH[command.name.toLowerCase()];
    if (translated) return translated;
  }
  return command.description;
}
