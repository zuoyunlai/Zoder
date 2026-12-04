import type { Language } from "./i18n";

export type ExtensionKind = "builtin" | "platform" | "mcp";

export interface ExtensionServerLike {
  type?: string;
  name?: string;
  command?: string;
  args?: string[];
  env?: Array<{ name: string; value: string }>;
  url?: string;
  headers?: Array<{ name: string; value: string }>;
  description?: string;
}

export interface GooseExtension {
  type: ExtensionKind;
  name?: string;
  display_name?: string;
  description?: string;
  bundled?: boolean;
  timeout?: number;
  available_tools?: string[];
  server?: ExtensionServerLike;
}

export interface ExtensionEntry {
  extension: GooseExtension;
  enabled: boolean;
  configKey?: string;
}

export interface ExtensionList {
  extensions: ExtensionEntry[];
  available: ExtensionEntry[];
  warnings: string[];
}

export function extensionName(extension: GooseExtension): string {
  return (
    extension.display_name ??
    extension.name ??
    extension.server?.name ??
    extension.type
  );
}

export function extensionKey(extension: GooseExtension): string {
  return (
    extension.name ??
    extension.server?.name ??
    extension.display_name ??
    extension.type
  );
}

export function extensionKindLabel(kind: ExtensionKind): string {
  if (kind === "mcp") return "MCP";
  if (kind === "builtin") return "内置";
  return "平台";
}

export function isOfficialExtension(entry: ExtensionEntry): boolean {
  return entry.extension.bundled === true;
}

export function splitCommandLine(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (const character of value) {
    if (quote) {
      if (character === quote) {
        quote = null;
      } else {
        current += character;
      }
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (/\s/.test(character)) {
      if (current) {
        parts.push(current);
        current = "";
      }
    } else {
      current += character;
    }
  }
  if (current) parts.push(current);
  return parts;
}

const OFFICIAL_DESCRIPTION_ZH: Record<string, string> = {
  Analyze:
    "使用 tree-sitter 分析代码结构：目录概览、文件详情、符号调用图",
  Apps:
    "通过对话创建和管理自定义应用；应用由 HTML/CSS/JavaScript 构成，在沙箱窗口中运行",
  Developer: "编写和编辑文件，并执行 shell 命令",
  "Extension Manager": "启用扩展管理工具，用于发现、启用和停用扩展",
  Summon: "加载知识并将任务委派给子代理",
  "Top Of Mind": "通过 GOOSE_MOIM_MESSAGE_TEXT 等环境变量在每轮对话中注入自定义上下文",
  "Auto Visualiser": "通过界面生成扩展自动查看你的数据",
  "Chat Recall": "搜索历史对话并加载会话摘要，作为上下文记忆",
  "Code Mode": "通过代码执行调用扩展工具，节省 token",
  "Computer Controller": "无需开发者背景即可使用的通用电脑控制工具",
  Memory: "在使用过程中教会 goose 你的偏好",
  Summarize: "在单次调用中加载文件或目录并获取模型摘要",
  Todo: "启用待办清单，让 goose 跟踪正在做的事",
  Tutorial: "访问交互式教程和指南",
};

export function localizedExtensionDescription(
  extension: GooseExtension,
  language: Language,
): string {
  if (language === "zh") {
    const key =
      extension.display_name ??
      extension.name ??
      extension.server?.name ??
      "";
    const translated = OFFICIAL_DESCRIPTION_ZH[key];
    if (translated) return translated;
  }
  return extension.description ?? "";
}
