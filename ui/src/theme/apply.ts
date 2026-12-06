import type { ThemeRegistry } from "./types";

let appliedKeys: string[] = [];
let appliedFont: string | null = null;

function removeApplied() {
  for (const key of appliedKeys) {
    document.documentElement.style.removeProperty(key);
  }
  appliedKeys = [];
  if (appliedFont !== null) {
    document.body.style.removeProperty("font-family");
    appliedFont = null;
  }
}

export function clearTheme(): void {
  removeApplied();
}

export function applyTheme(
  registry: ThemeRegistry,
  mode: "light" | "dark",
): void {
  removeApplied();

  const variables = {
    ...(registry.cssVars.theme ?? {}),
    ...(registry.cssVars[mode] ?? {}),
  };

  for (const [key, value] of Object.entries(variables)) {
    document.documentElement.style.setProperty(key, value);
    appliedKeys.push(key);
  }

  document.documentElement.classList.toggle("dark", mode === "dark");

  const font = variables["--font-sans"] ?? variables["--font"];
  if (font) {
    document.body.style.fontFamily = font;
    appliedFont = font;
  }
}
