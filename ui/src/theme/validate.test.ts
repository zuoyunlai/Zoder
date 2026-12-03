import { describe, expect, it } from "vitest";
import { ThemeValidationError, validateTheme } from "./validate";

const validTheme = {
  name: "Test Theme",
  cssVars: {
    light: {
      "--primary": "oklch(0.62 0.19 260)",
      "--radius": "0.5rem",
      "--radius-sm": "0.3rem",
    },
  },
};

function expectInvalid(input: unknown) {
  expect(() => validateTheme(input)).toThrow(ThemeValidationError);
}

describe("validateTheme", () => {
  it("accepts a valid Ztheme registry", () => {
    expect(validateTheme(validTheme)).toMatchObject(validTheme);
  });

  it("accepts theme, light and dark sections", () => {
    expect(() =>
      validateTheme({
        cssVars: {
          theme: { "--font-sans": "Inter, system-ui, sans-serif" },
          light: { "--background": "oklch(1 0 0)" },
          dark: { "--background": "oklch(0.145 0 0)" },
        },
      }),
    ).not.toThrow();
  });

  it("rejects an arbitrary css block", () => {
    expectInvalid({ ...validTheme, css: "body { display: none }" });
  });

  it("rejects an html field", () => {
    expectInvalid({ ...validTheme, html: "<div/>" });
  });

  it("rejects unknown custom properties", () => {
    expectInvalid({
      cssVars: { light: { "--evil": "oklch(0.5 0.1 10)" } },
    });
  });

  it("rejects a css key nested inside a section", () => {
    expectInvalid({
      cssVars: { light: { "--primary": "oklch(0.5 0.1 10)", css: "x" } },
    });
  });

  it("rejects colours that are not oklch", () => {
    expectInvalid({
      cssVars: { light: { "--primary": "red; background:url(x)" } },
    });
  });

  it("rejects a radius with an unsupported unit", () => {
    expectInvalid({
      cssVars: { light: { "--radius": "10em" } },
    });
  });

  it("rejects shadows containing url()", () => {
    expectInvalid({
      cssVars: { dark: { "--shadow-lg": "0 0 2px url(x)" } },
    });
  });
});
