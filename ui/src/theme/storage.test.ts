import { beforeEach, describe, expect, it } from "vitest";
import { loadTheme, saveTheme, THEME_STORAGE_KEY } from "./storage";

describe("theme storage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("round-trips a valid theme", () => {
    const theme = {
      name: "Round Trip",
      cssVars: { light: { "--primary": "oklch(0.6 0.1 200)" } },
    };

    saveTheme(theme);

    expect(loadTheme()).toMatchObject(theme);
  });

  it("returns null and removes corrupted JSON", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "{not json");

    expect(loadTheme()).toBeNull();
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it("returns null and removes a theme that fails validation", () => {
    localStorage.setItem(
      THEME_STORAGE_KEY,
      JSON.stringify({ css: "body{}", cssVars: {} }),
    );

    expect(loadTheme()).toBeNull();
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });
});
