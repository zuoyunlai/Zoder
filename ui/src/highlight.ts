import { useDeferredValue, useEffect, useState, type CSSProperties } from "react";
import type { ThemedToken } from "shiki";

const LANGUAGES = [
  "bash",
  "c",
  "cpp",
  "csharp",
  "css",
  "diff",
  "dockerfile",
  "go",
  "html",
  "ini",
  "java",
  "javascript",
  "json",
  "jsonc",
  "jsx",
  "kotlin",
  "lua",
  "markdown",
  "php",
  "powershell",
  "python",
  "r",
  "ruby",
  "rust",
  "scss",
  "sql",
  "swift",
  "toml",
  "tsx",
  "typescript",
  "vue",
  "xml",
  "yaml",
] as const;

const LANG_SET = new Set<string>(LANGUAGES);
const ALIASES: Record<string, string> = {
  c: "c",
  cc: "cpp",
  cjs: "javascript",
  conf: "ini",
  cpp: "cpp",
  cs: "csharp",
  dockerfile: "dockerfile",
  h: "c",
  hpp: "cpp",
  htm: "html",
  html: "html",
  js: "javascript",
  jsonc: "jsonc",
  kt: "kotlin",
  md: "markdown",
  mjs: "javascript",
  ps1: "powershell",
  py: "python",
  rb: "ruby",
  rs: "rust",
  scss: "scss",
  sh: "bash",
  shell: "bash",
  svg: "xml",
  ts: "typescript",
  tsx: "tsx",
  vue: "vue",
  yml: "yaml",
  zsh: "bash",
};

export function normalizeLanguage(value?: string | null): string | null {
  if (!value) return null;
  const key = value.trim().toLowerCase();
  const language = ALIASES[key] ?? key;
  return LANG_SET.has(language) ? language : null;
}

export function languageFromPath(path: string): string | null {
  const name = path.split(/[\\/]/).pop() ?? path;
  if (name.toLowerCase() === "dockerfile") return "dockerfile";
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  return normalizeLanguage(name.slice(dot + 1));
}

let shikiModule: Promise<typeof import("shiki")> | null = null;
let regexEngine: Promise<typeof import("shiki/engine/javascript")> | null = null;
const highlighters = new Map<string, Promise<import("shiki").Highlighter>>();
const cache = new Map<string, ThemedToken[][]>();
const MAX_CACHE = 40;

function getHighlighter(language: string) {
  shikiModule ??= import("shiki");
  regexEngine ??= import("shiki/engine/javascript");
  let instance = highlighters.get(language);
  if (!instance) {
    instance = Promise.all([shikiModule, regexEngine]).then(
      ([{ createHighlighter }, { createJavaScriptRegexEngine }]) =>
        createHighlighter({
          themes: ["github-light", "github-dark"],
          langs: [language as import("shiki").BundledLanguage],
          engine: createJavaScriptRegexEngine(),
        }),
    );
    highlighters.set(language, instance);
  }
  return instance;
}

export async function highlightTokens(
  code: string,
  language: string,
): Promise<ThemedToken[][]> {
  const key = `${language}\u0000${code}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const instance = await getHighlighter(language);
  const result = instance.codeToTokens(code, {
    lang: language as import("shiki").BundledLanguage,
    themes: { light: "github-light", dark: "github-dark" },
    defaultColor: false,
  });
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, result.tokens);
  return result.tokens;
}

export function useHighlightedTokens(
  code: string,
  language?: string | null,
): ThemedToken[][] | null {
  const deferred = useDeferredValue(code);
  const lang = normalizeLanguage(language);
  const [tokens, setTokens] = useState<ThemedToken[][] | null>(null);

  useEffect(() => {
    let cancelled = false;
    setTokens(null);
    if (!lang || deferred.length > 200_000) return;
    highlightTokens(deferred, lang)
      .then((value) => {
        if (!cancelled) setTokens(value);
      })
      .catch(() => {
        if (!cancelled) setTokens(null);
      });
    return () => {
      cancelled = true;
    };
  }, [deferred, lang]);

  return tokens;
}

export function tokenStyle(token: ThemedToken): CSSProperties {
  return (token.htmlStyle ?? {}) as CSSProperties;
}
