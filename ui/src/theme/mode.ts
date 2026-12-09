import { applyTheme } from "./apply";
import { loadTheme } from "./storage";
import { applyPalette, loadPalette } from "./palette";
import { createVersionedStorage } from "../settings/schema";

export type ThemeMode = "light" | "dark" | "system";

export const THEME_MODE_KEY = "zoder.theme-mode";

let systemMedia: MediaQueryList | null = null;

function ensureSystemListener(): void {
  if (systemMedia || typeof window === "undefined" || !window.matchMedia) {
    return;
  }
  systemMedia = window.matchMedia("(prefers-color-scheme: dark)");
  systemMedia.addEventListener?.("change", () => {
    if (loadThemeMode() === "system") applyThemeMode("system");
  });
}

export function resolveThemeMode(mode: ThemeMode): "light" | "dark" {
  if (mode === "system") {
    if (typeof window !== "undefined" && window.matchMedia) {
      return window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
    }
    return "light";
  }
  return mode;
}

const modeStorage = createVersionedStorage({
  key: THEME_MODE_KEY,
  version: 1,
  empty: () => "light" as ThemeMode,
  parse: (value) =>
    value === "light" || value === "dark" || value === "system"
      ? value
      : undefined,
});

export function loadThemeMode(): ThemeMode {
  return modeStorage.load();
}

export function saveThemeMode(mode: ThemeMode): void {
  modeStorage.save(mode);
}

export function applyThemeMode(mode: ThemeMode): void {
  if (mode === "system") ensureSystemListener();
  const resolved = resolveThemeMode(mode);
  applyPalette(loadPalette());
  const theme = loadTheme();
  if (theme) {
    applyTheme(theme, resolved);
  } else {
    document.documentElement.classList.toggle("dark", resolved === "dark");
  }
}
