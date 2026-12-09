import type { Language } from "./i18n";

const KNOWN_TOOL_DESCRIPTIONS_ZH: Record<string, string> = {
  shell: "在当前目录执行 shell 命令，返回 stdout 和 stderr；超长输出会写入临时文件。",
  write: "新建文件或覆盖已有文件，必要时自动创建父目录。",
  edit: "按精确且唯一的匹配替换文件中的文本；替换内容留空表示删除。",
  tree: "以树形列出目录及行数，遍历时遵循 .gitignore。",
  read_section: "按标题读取 Markdown 的单个章节，避免读取整个文件。",
  read_image:
    "读取本地路径或 http(s) 地址中的图片（PNG、JPEG、GIF、WebP）以供查看。",
  analyze: "分析代码结构：目录概览、文件详情或符号调用图。",
};

const BUILTIN_EXTENSIONS = new Set(["developer", "analyze"]);

export function baseToolName(name: string): string {
  const separator = name.indexOf("__");
  if (separator > 0 && BUILTIN_EXTENSIONS.has(name.slice(0, separator))) {
    return name.slice(separator + 2);
  }
  return name;
}

export function localizedToolDescription(
  name: string,
  description: string,
  language: Language,
): string {
  if (language === "zh") {
    const translated = KNOWN_TOOL_DESCRIPTIONS_ZH[baseToolName(name)];
    if (translated) return translated;
  }
  return description;
}
