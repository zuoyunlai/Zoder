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

export function languageFromToolTitle(title: string): string | null {
  const names = title.match(/[\w./\\*-]+\.[A-Za-z0-9]+/g) ?? [];
  for (const name of names) {
    const language = languageFromPath(name);
    if (language) return language;
  }
  return null;
}

const LANGUAGE_LOADERS: Record<string, () => Promise<unknown>> = {
  bash: () => import("@shikijs/langs/bash"),
  c: () => import("@shikijs/langs/c"),
  cpp: () => import("@shikijs/langs/cpp"),
  csharp: () => import("@shikijs/langs/csharp"),
  css: () => import("@shikijs/langs/css"),
  diff: () => import("@shikijs/langs/diff"),
  dockerfile: () => import("@shikijs/langs/dockerfile"),
  go: () => import("@shikijs/langs/go"),
  html: () => import("@shikijs/langs/html"),
  ini: () => import("@shikijs/langs/ini"),
  java: () => import("@shikijs/langs/java"),
  javascript: () => import("@shikijs/langs/javascript"),
  json: () => import("@shikijs/langs/json"),
  jsonc: () => import("@shikijs/langs/jsonc"),
  jsx: () => import("@shikijs/langs/jsx"),
  kotlin: () => import("@shikijs/langs/kotlin"),
  lua: () => import("@shikijs/langs/lua"),
  markdown: () => import("@shikijs/langs/markdown"),
  php: () => import("@shikijs/langs/php"),
  powershell: () => import("@shikijs/langs/powershell"),
  python: () => import("@shikijs/langs/python"),
  r: () => import("@shikijs/langs/r"),
  ruby: () => import("@shikijs/langs/ruby"),
  rust: () => import("@shikijs/langs/rust"),
  scss: () => import("@shikijs/langs/scss"),
  sql: () => import("@shikijs/langs/sql"),
  swift: () => import("@shikijs/langs/swift"),
  toml: () => import("@shikijs/langs/toml"),
  tsx: () => import("@shikijs/langs/tsx"),
  typescript: () => import("@shikijs/langs/typescript"),
  vue: () => import("@shikijs/langs/vue"),
  xml: () => import("@shikijs/langs/xml"),
  yaml: () => import("@shikijs/langs/yaml"),
};

const highlighters = new Map<string, Promise<import("shiki").Highlighter>>();
const cache = new Map<string, ThemedToken[][]>();
const MAX_CACHE = 40;

function getHighlighter(language: string) {
  let instance = highlighters.get(language);
  const loader = LANGUAGE_LOADERS[language];
  if (!loader) return Promise.reject(new Error(`unsupported language: ${language}`));
  if (!instance) {
    instance = Promise.all([
      import("shiki/core"),
      import("shiki/engine/javascript"),
      import("@shikijs/themes/github-light"),
      import("@shikijs/themes/github-dark"),
      loader(),
    ]).then(
      ([
        { createHighlighterCore },
        { createJavaScriptRegexEngine },
        light,
        dark,
        languageModule,
      ]) =>
        createHighlighterCore({
          themes: [
            (light as { default: never }).default,
            (dark as { default: never }).default,
          ],
          langs: [(languageModule as { default: never }).default],
          engine: createJavaScriptRegexEngine(),
        }) as unknown as import("shiki").Highlighter,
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
