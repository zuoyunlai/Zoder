import { beforeEach, describe, expect, it } from "vitest";
import { applyTheme } from "./apply";
import type { ThemeRegistry } from "./types";

const lightTheme: ThemeRegistry = {
  name: "Light",
  cssVars: {
    light: {
      "--primary": "oklch(0.62 0.19 260)",
      "--ring": "oklch(0.7 0.1 260)",
    },
    dark: {
      "--primary": "oklch(0.8 0.12 260)",
    },
  },
};

describe("applyTheme", () => {
  beforeEach(() => {
    document.documentElement.removeAttribute("style");
    document.documentElement.classList.remove("dark");
    document.body.removeAttribute("style");
  });

  it("applies light variables to the document root", () => {
    applyTheme(lightTheme, "light");

    expect(
      document.documentElement.style.getPropertyValue("--primary"),
    ).toBe("oklch(0.62 0.19 260)");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("applies dark variables and toggles the dark class", () => {
    applyTheme(lightTheme, "dark");

    expect(
      document.documentElement.style.getPropertyValue("--primary"),
    ).toBe("oklch(0.8 0.12 260)");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("removes variables from a previously applied theme", () => {
    applyTheme(lightTheme, "light");
    applyTheme({ cssVars: { light: { "--primary": "oklch(0.5 0.1 10)" } } }, "light");

    expect(
      document.documentElement.style.getPropertyValue("--primary"),
    ).toBe("oklch(0.5 0.1 10)");
    expect(document.documentElement.style.getPropertyValue("--ring")).toBe("");
  });

  it("applies font variables to the body", () => {
    applyTheme(
      {
        cssVars: {
          theme: { "--font-sans": "Inter, system-ui, sans-serif" },
        },
      },
      "light",
    );

    expect(document.body.style.fontFamily).toBe("Inter, system-ui, sans-serif");
  });
});
