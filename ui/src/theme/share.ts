import type { ThemeRegistry } from "./types";

export function themeFileName(theme: ThemeRegistry): string {
  const base = (theme.name ?? "theme")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9一-鿿_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${base || "theme"}.ztheme.json`;
}

export function serializeTheme(theme: ThemeRegistry): string {
  return JSON.stringify(theme, null, 2);
}
