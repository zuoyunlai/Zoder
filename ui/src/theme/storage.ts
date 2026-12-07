import type { ThemeRegistry } from "./types";
import { createVersionedStorage } from "../settings/schema";
import { validateTheme } from "./validate";

export const THEME_STORAGE_KEY = "zoder.ztheme";

const themeStorage = createVersionedStorage<ThemeRegistry | null>({
  key: THEME_STORAGE_KEY,
  version: 1,
  empty: () => null,
  parse: (value) => {
    if (!value || typeof value !== "object") return undefined;
    try {
      return validateTheme(value);
    } catch {
      return undefined;
    }
  },
});

export function saveTheme(theme: ThemeRegistry): void {
  themeStorage.save(theme);
}

export function removeTheme(): void {
  try {
    localStorage.removeItem(THEME_STORAGE_KEY);
  } catch {
    // Storage may be unavailable; nothing to remove then.
  }
}

export function loadTheme(): ThemeRegistry | null {
  const theme = themeStorage.load();
  if (theme) return theme;
  try {
    localStorage.removeItem(THEME_STORAGE_KEY);
  } catch {
    // Storage may be unavailable; there is nothing to remove then.
  }
  return null;
}
