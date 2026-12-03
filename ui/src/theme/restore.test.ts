import { beforeEach, describe, expect, it } from "vitest";
import { restoreTheme } from "./restore";
import { saveTheme } from "./storage";

describe("restoreTheme", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("style");
    document.documentElement.classList.remove("dark");
    document.body.removeAttribute("style");
  });

  it("reapplies a saved theme on startup", () => {
    saveTheme({
      name: "Saved",
      cssVars: { light: { "--primary": "oklch(0.4 0.1 100)" } },
    });

    expect(restoreTheme("light")).toBe(true);
    expect(
      document.documentElement.style.getPropertyValue("--primary"),
    ).toBe("oklch(0.4 0.1 100)");
  });

  it("does nothing when no theme is stored", () => {
    expect(restoreTheme("light")).toBe(false);
  });
});
