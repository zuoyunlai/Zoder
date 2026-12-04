import { afterEach, describe, expect, it } from "vitest";
import { getLanguage, setLanguage, translate } from "./i18n";
import { localizedExtensionDescription } from "./extensions";

describe("i18n", () => {
  afterEach(() => {
    setLanguage("zh");
    window.localStorage.clear();
  });

  it("defaults to Chinese", () => {
    expect(getLanguage()).toBe("zh");
    expect(translate("新建会话")).toBe("新建会话");
  });

  it("translates text and interpolates parameters", () => {
    setLanguage("en");

    expect(translate("新建会话")).toBe("New chat");
    expect(translate("在 {name} 新建会话", { name: "Zoder" })).toBe(
      "New chat in Zoder",
    );
    expect(window.localStorage.getItem("zoder.language")).toBe("en");
  });

  it("falls back to the Chinese text for unknown strings", () => {
    setLanguage("en");
    expect(translate("没有这个键")).toBe("没有这个键");
  });
});

describe("extension descriptions", () => {
  it("localizes official extensions and keeps other descriptions", () => {
    const developer = {
      type: "platform" as const,
      display_name: "Developer",
      description: "Write and edit files",
    };

    expect(localizedExtensionDescription(developer, "zh")).toContain("编写");
    expect(localizedExtensionDescription(developer, "en")).toBe(
      "Write and edit files",
    );

    const custom = {
      type: "mcp" as const,
      server: { name: "fs" },
      description: "Filesystem access",
    };
    expect(localizedExtensionDescription(custom, "zh")).toBe(
      "Filesystem access",
    );
  });
});
