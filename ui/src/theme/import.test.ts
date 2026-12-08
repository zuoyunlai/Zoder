import { describe, expect, it } from "vitest";
import { normalizeTheme } from "./import";
import { ThemeValidationError, validateTheme } from "./validate";

const registryItem = {
  name: "留白",
  type: "registry:style",
  css: {
    "@layer base": { body: { "letter-spacing": "var(--tracking-normal)" } },
  },
  cssVars: {
    theme: {
      "font-sans": "Inter, system-ui, sans-serif",
      radius: "0.375rem",
      "tracking-tight": "calc(var(--tracking-normal) - 0.025em)",
      "tracking-normal": "0em",
    },
    light: {
      background: "oklch(1 0 0)",
      primary: "oklch(0.5731 0.1886 259.8529)",
      "chart-1": "oklch(0.62 0.19 260)",
      sidebar: "oklch(0.98 0 0)",
      radius: "0.375rem",
      "letter-spacing": "0em",
      "shadow-sm": "hsl(0 0% 0% / 0.05) 0px 1px 2px 0px",
    },
    dark: {
      background: "oklch(0.145 0 0)",
      primary: "oklch(0.8 0.12 260)",
    },
  },
};

describe("normalizeTheme", () => {
  it("normalizes a full Ztheme registry item", () => {
    const result = normalizeTheme(registryItem);

    expect(result.theme.name).toBe("留白");
    expect(result.theme.cssVars.theme?.["--font-sans"]).toBe(
      "Inter, system-ui, sans-serif",
    );
    expect(result.theme.cssVars.theme?.["--radius"]).toBe("0.375rem");
    expect(result.theme.cssVars.light?.["--background"]).toBe("oklch(1 0 0)");
    expect(result.theme.cssVars.light?.["--primary"]).toBe(
      "oklch(0.5731 0.1886 259.8529)",
    );
    expect(result.theme.cssVars.dark?.["--primary"]).toBe(
      "oklch(0.8 0.12 260)",
    );
    expect(() => validateTheme(result.theme)).not.toThrow();
  });

  it("drops variables Zoder does not render", () => {
    const result = normalizeTheme(registryItem);

    expect(result.theme.cssVars.light?.["--chart-1"]).toBeUndefined();
    expect(result.theme.cssVars.light?.["--sidebar"]).toBeUndefined();
    expect(result.theme.cssVars.light?.["--letter-spacing"]).toBeUndefined();
    expect(result.theme.cssVars.theme?.["--tracking-tight"]).toBeUndefined();
    expect(result.theme.cssVars.theme?.["--tracking-normal"]).toBe("0em");
    expect(result.ignored).toEqual([
      "--chart-1",
      "--letter-spacing",
      "--sidebar",
      "--tracking-tight",
    ]);
  });

  it("accepts the compatibility variable JSON", () => {
    const result = normalizeTheme({
      cssVars: {
        light: { "--primary": "oklch(0.6 0.1 200)" },
        dark: { "--primary": "oklch(0.8 0.1 200)" },
      },
    });

    expect(result.theme.cssVars.light).toEqual({
      "--primary": "oklch(0.6 0.1 200)",
    });
    expect(result.ignored).toEqual([]);
  });

  it("ignores unknown sections instead of failing the whole import", () => {
    const result = normalizeTheme({
      name: "Brands",
      cssVars: {
        light: { "--primary": "oklch(0.6 0.1 200)" },
        brands: { "--primary": "oklch(0.7 0.1 200)" },
      },
    });

    expect(result.theme.cssVars.light?.["--primary"]).toBe(
      "oklch(0.6 0.1 200)",
    );
  });

  it("ignores Ztheme shadow base parameters", () => {
    const result = normalizeTheme({
      name: "Shadow",
      cssVars: {
        light: {
          "--background": "oklch(1 0 0)",
          "shadow-color": "#1A1024",
          "shadow-opacity": "0.18",
          "shadow-blur": "24px",
          "shadow-spread": "-6px",
          "shadow-offset-x": "6px",
          "shadow-offset-y": "10px",
          "shadow-sm": "6px 10px 24px -6px hsl(270 38% 10% / 0.18)",
        },
        dark: {
          "--background": "oklch(0.145 0 0)",
          "shadow-color": "#000000",
        },
      },
    });

    expect(result.theme.cssVars.light?.["--shadow-color"]).toBeUndefined();
    expect(result.theme.cssVars.light?.["--shadow-opacity"]).toBeUndefined();
    expect(result.theme.cssVars.light?.["--shadow-sm"]).toBe(
      "6px 10px 24px -6px hsl(270 38% 10% / 0.18)",
    );
    expect(result.ignored).toEqual([
      "--shadow-blur",
      "--shadow-color",
      "--shadow-offset-x",
      "--shadow-offset-y",
      "--shadow-opacity",
      "--shadow-spread",
    ]);
    expect(() => validateTheme(result.theme)).not.toThrow();
  });

  it("still rejects a supported colour that is not oklch", () => {
    expect(() =>
      normalizeTheme({ cssVars: { light: { primary: "red" } } }),
    ).toThrow(ThemeValidationError);
  });

  it("rejects a theme with no supported variables", () => {
    expect(() =>
      normalizeTheme({ cssVars: {}, css: "body { display: none }" }),
    ).toThrow(ThemeValidationError);
  });
});
