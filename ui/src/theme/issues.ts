import type { Language } from "../i18n";

const PATTERNS: Array<{
  pattern: RegExp;
  format: (subject: string) => string;
}> = [
  {
    pattern: /^the link does not point to a Ztheme theme$/,
    format: () => "链接没有指向 Ztheme 主题",
  },
  {
    pattern: /^could not read the theme from the link$/,
    format: () => "无法从链接读取主题",
  },
  {
    pattern: /^the theme link did not return JSON$/,
    format: () => "主题链接没有返回 JSON",
  },
  {
    pattern: /^the theme is too large$/,
    format: () => "主题数据过大",
  },
  {
    pattern: /^theme contains no supported variables$/,
    format: () => "没有可用的主题变量",
  },
  {
    pattern: /^(.*) is not a supported theme variable$/,
    format: (subject) => `${subject} 不是支持的主题变量`,
  },
  {
    pattern: /^(.*) is not a supported section$/,
    format: (subject) => `${subject} 不是支持的分区`,
  },
  {
    pattern: /^(.*) is not allowed$/,
    format: (subject) => `${subject} 不允许使用`,
  },
  {
    pattern: /^(.*) must be an oklch\(\) colour$/,
    format: (subject) => `${subject} 必须是 oklch() 颜色`,
  },
  {
    pattern: /^(.*) must be a rem or px length$/,
    format: (subject) => `${subject} 必须是 rem 或 px 长度`,
  },
  {
    pattern: /^(.*) must be an em or rem length$/,
    format: (subject) => `${subject} 必须是 em 或 rem 长度`,
  },
  {
    pattern: /^(.*) is not a safe font stack$/,
    format: (subject) => `${subject} 不是安全的字体栈`,
  },
  {
    pattern: /^(.*) is not a safe shadow value$/,
    format: (subject) => `${subject} 不是安全的阴影值`,
  },
  {
    pattern: /^(.*) must be a string$/,
    format: (subject) => `${subject} 必须是字符串`,
  },
  {
    pattern: /^(.*) must be an object$/,
    format: (subject) => `${subject} 必须是对象`,
  },
];

export function localizeThemeIssue(
  issue: string,
  language: Language,
): string {
  if (language !== "zh") return issue;
  for (const { pattern, format } of PATTERNS) {
    const match = pattern.exec(issue);
    if (match) return format(match[1]);
  }
  return issue;
}
