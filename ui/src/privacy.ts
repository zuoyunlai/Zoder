export interface RedactionInfo {
  patterns: string[];
  builtin: string[];
  path: string;
}

export function parsePatterns(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function patternsToText(patterns: string[]): string {
  return patterns.join("\n");
}
