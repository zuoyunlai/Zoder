import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyThemeMode,
  loadThemeMode,
  resolveThemeMode,
  saveThemeMode,
} from "./mode";

describe("theme mode", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove("dark");
  });

  it("defaults to light and round-trips a mode", () => {
    expect(loadThemeMode()).toBe("light");
    saveThemeMode("dark");
    expect(loadThemeMode()).toBe("dark");
  });

  it("resolves system mode from the media query", () => {
    const matchMedia = vi.fn().mockReturnValue({ matches: true });
    window.matchMedia = matchMedia as unknown as typeof window.matchMedia;

    expect(resolveThemeMode("system")).toBe("dark");
    expect(matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: dark)");
  });

  it("toggles the dark class when no theme is saved", () => {
    applyThemeMode("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    applyThemeMode("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});
