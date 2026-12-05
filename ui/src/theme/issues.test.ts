import { describe, expect, it } from "vitest";
import { localizeThemeIssue } from "./issues";

describe("localizeThemeIssue", () => {
  it("translates common validation messages to Chinese", () => {
    expect(
      localizeThemeIssue(
        "cssVars.light.--chart-1 is not a supported theme variable",
        "zh",
      ),
    ).toBe("cssVars.light.--chart-1 不是支持的主题变量");
    expect(
      localizeThemeIssue("cssVars.light is not a supported section", "zh"),
    ).toBe("cssVars.light 不是支持的分区");
    expect(
      localizeThemeIssue("theme.css is not allowed", "zh"),
    ).toBe("theme.css 不允许使用");
    expect(
      localizeThemeIssue(
        "cssVars.dark.--primary must be an oklch() colour",
        "zh",
      ),
    ).toBe("cssVars.dark.--primary 必须是 oklch() 颜色");
  });

  it("keeps English messages in English", () => {
    const message = "cssVars.light.--primary must be an oklch() colour";
    expect(localizeThemeIssue(message, "en")).toBe(message);
  });

  it("passes through unknown messages unchanged", () => {
    expect(localizeThemeIssue("something else", "zh")).toBe("something else");
  });
});
