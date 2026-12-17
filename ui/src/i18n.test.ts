import { afterEach, describe, expect, it } from "vitest";
import {
  getLanguage,
  hasEnglishTranslation,
  REMOTE_UNAVAILABLE_TEXT,
  setLanguage,
  translate,
} from "./i18n";
import { localizedExtensionDescription } from "./extensions";
import { DEFAULT_SHORTCUT_COMMANDS } from "./shortcuts/defaults";

const sources = import.meta.glob(["./**/*.ts", "./**/*.tsx"], {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;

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
    expect(JSON.parse(window.localStorage.getItem("zoder.language") ?? "{}").value).toBe("en");
  });

  it("falls back to the Chinese text for unknown strings", () => {
    setLanguage("en");
    expect(translate("没有这个键")).toBe("没有这个键");
  });

  it("has English entries for mode labels passed through t()", () => {
    const app =
      (sources["./App.tsx"] ?? "") +
      (sources["./app/appViewState.ts"] ?? "");
    const block =
      app.match(/const MODE_LABELS: Record<string, string> = \{([\s\S]*?)\};/)?.[1] ?? "";
    const values = [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    expect(values.length).toBeGreaterThan(0);
    for (const value of values) {
      expect(hasEnglishTranslation(value), value).toBe(true);
    }
  });

  it("has English entries for every shortcut label and category passed through t()", () => {
    expect(DEFAULT_SHORTCUT_COMMANDS).toHaveLength(13);
    for (const command of DEFAULT_SHORTCUT_COMMANDS) {
      expect(
        hasEnglishTranslation(command.labelKey),
        `${command.id} label ${command.labelKey}`,
      ).toBe(true);
      expect(
        hasEnglishTranslation(command.categoryKey),
        `${command.id} category ${command.categoryKey}`,
      ).toBe(true);
    }
  });

  it("has English entries for every shortcut scope name passed through t()", () => {
    const settings =
      sources["./components/settings/KeyboardSettings.tsx"] ?? "";
    // Tolerant on the declaration's type annotation so a signature change fails
    // with a useful message instead of a confusing "expected length 6".
    const block =
      settings.match(/const SCOPE_LABELS[^=]*= \{([\s\S]*?)\};/)?.[1] ?? "";
    const values = [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    expect(values).toHaveLength(6);
    for (const value of values) {
      expect(hasEnglishTranslation(value), value).toBe(true);
    }
  });

  it("has English entries for every literal t() key in the source", () => {
    const missing = new Set<string>();
    for (const [file, text] of Object.entries(sources)) {
      if (file.includes(".test.") || file.endsWith("/i18n.ts")) continue;
      for (const match of text.matchAll(/\b(?:t|translate)\(\s*"([^"\n]+)"/g)) {
        const key = match[1].replace(/\\(["\\])/g, "$1");
        if (!hasEnglishTranslation(key)) missing.add(key);
      }
    }
    expect([...missing].sort()).toEqual([]);
  });

  /**
   * The literal scan above only matches quoted keys and skips `i18n.ts` itself, so now
   * that every remote gate renders `t(REMOTE_UNAVAILABLE_TEXT)` a split between the
   * constant's value and the EN table is invisible to it. Pin the link from both ends.
   */
  it("has an English entry for the shared remote-unavailable constant", () => {
    expect(hasEnglishTranslation(REMOTE_UNAVAILABLE_TEXT)).toBe(true);

    setLanguage("en");
    expect(translate(REMOTE_UNAVAILABLE_TEXT)).toBe(
      "This feature is not available in remote workspace mode",
    );
    setLanguage("zh");
    expect(translate(REMOTE_UNAVAILABLE_TEXT)).toBe(REMOTE_UNAVAILABLE_TEXT);
  });

  /**
   * Structural lock for the other half of the same blind spot: a call site that re-inlines
   * the sentence in its own file would render identically and no behavioural test can tell,
   * so the ownership of the copy is checked on the source text instead.
   */
  it("keeps the remote-unavailable sentence owned by one exported constant", () => {
    const handCopied: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      if (file.endsWith("/i18n.ts")) continue;
      if (text.includes(REMOTE_UNAVAILABLE_TEXT)) handCopied.push(file);
    }
    expect(handCopied.sort()).toEqual([]);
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
