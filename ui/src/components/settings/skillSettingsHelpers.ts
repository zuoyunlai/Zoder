import type { SkillEntry } from "../../skills";
import type { SkillProbeVerdict } from "../../skillProbe";

export const DEFAULT_PROBE_PROMPT =
  "帮我实现一个新功能：给设置页增加一个导出按钮，直接开始写。";

export const PROBE_VERDICT_LABEL: Record<SkillProbeVerdict, string> = {
  "before-code": "写代码前加载",
  "after-code": "写代码后加载",
  missed: "未加载",
  timeout: "超时",
};

export function configOptionValue(options: unknown, id: string): string | undefined {
  if (!Array.isArray(options)) return undefined;
  const found = options.find(
    (option) =>
      typeof option === "object" &&
      option !== null &&
      (option as { id?: string }).id === id,
  ) as { currentValue?: string } | undefined;
  return found?.currentValue;
}

export interface Draft {
  entry: SkillEntry | null;
  name: string;
  description: string;
  content: string;
  global: boolean;
}

export function emptyDraft(): Draft {
  return {
    entry: null,
    name: "",
    description: "",
    content: "",
    global: false,
  };
}

export function draftFrom(entry: SkillEntry): Draft {
  return {
    entry,
    name: entry.name,
    description: entry.description,
    content: entry.content,
    global: entry.global,
  };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function normalizedPath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join("/");
}

export function isInsideWorkspace(path: string, workspace: string): boolean {
  const root = normalizedPath(workspace).toLowerCase();
  const target = normalizedPath(path).toLowerCase();
  return target === root || target.startsWith(`${root}/`);
}

export interface CollectionCache {
  text: string;
  savedAt: string;
}

export function collectionCacheKey(url: string): string {
  return `zoder.skillCollection.${url}`;
}

export function loadCollectionCache(url: string): CollectionCache | null {
  try {
    const raw = localStorage.getItem(collectionCacheKey(url));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CollectionCache>;
    if (typeof parsed.text !== "string" || typeof parsed.savedAt !== "string") {
      return null;
    }
    return { text: parsed.text, savedAt: parsed.savedAt };
  } catch {
    return null;
  }
}

export function saveCollectionCache(url: string, text: string): void {
  try {
    localStorage.setItem(
      collectionCacheKey(url),
      JSON.stringify({ text, savedAt: new Date().toISOString() }),
    );
  } catch {
    // A full or disabled localStorage must not block the download.
  }
}
