import type { ThemeRegistry } from "./types";
import { validateTheme } from "./validate";

export const THEME_STORAGE_KEY = "zoder.ztheme";

export function saveTheme(theme: ThemeRegistry): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(theme));
  } catch {
    // Storage may be unavailable or full; the theme still applies for this session.
  }
}

export function removeTheme(): void {
  try {
    localStorage.removeItem(THEME_STORAGE_KEY);
  } catch {
    // Storage may be unavailable; nothing to remove then.
  }
}

export function loadTheme(): ThemeRegistry | null {
  const raw = localStorage.getItem(THEME_STORAGE_KEY);
  if (!raw) return null;

  try {
    return validateTheme(JSON.parse(raw));
  } catch {
    localStorage.removeItem(THEME_STORAGE_KEY);
    return null;
  }
}
