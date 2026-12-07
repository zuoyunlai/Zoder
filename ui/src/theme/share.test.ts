import { describe, expect, it } from "vitest";
import { serializeTheme, themeFileName } from "./share";

const theme = {
  name: "Ocean Blue",
  cssVars: { light: { "--primary": "oklch(0.6 0.1 200)" } },
};

describe("theme sharing", () => {
  it("builds a safe file name", () => {
    expect(themeFileName(theme)).toBe("ocean-blue.ztheme.json");
    expect(themeFileName({ cssVars: {} })).toBe("theme.ztheme.json");
    expect(themeFileName({ name: "  ", cssVars: {} })).toBe(
      "theme.ztheme.json",
    );
    expect(themeFileName({ name: "海 洋", cssVars: {} })).toBe(
      "海-洋.ztheme.json",
    );
  });

  it("serializes the theme as pretty JSON", () => {
    const text = serializeTheme(theme);

    expect(JSON.parse(text)).toEqual(theme);
    expect(text).toContain("\n  \"name\"");
  });
});
