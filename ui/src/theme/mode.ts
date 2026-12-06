import { applyTheme } from "./apply";
import { loadTheme } from "./storage";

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

export function loadThemeMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(THEME_MODE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") {
      return raw;
    }
  } catch {
    // Storage may be unavailable; fall back to light.
  }
  return "light";
}

export function saveThemeMode(mode: ThemeMode): void {
  try {
    localStorage.setItem(THEME_MODE_KEY, mode);
  } catch {
    // Storage may be unavailable; the mode still applies for this session.
  }
}

export function applyThemeMode(mode: ThemeMode): void {
  if (mode === "system") ensureSystemListener();
  const resolved = resolveThemeMode(mode);
  const theme = loadTheme();
  if (theme) {
    applyTheme(theme, resolved);
  } else {
    document.documentElement.classList.toggle("dark", resolved === "dark");
  }
}
