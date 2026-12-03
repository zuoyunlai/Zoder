import { applyTheme } from "./apply";
import { loadTheme } from "./storage";

export function restoreTheme(mode: "light" | "dark"): boolean {
  const theme = loadTheme();
  if (!theme) return false;
  applyTheme(theme, mode);
  return true;
}
