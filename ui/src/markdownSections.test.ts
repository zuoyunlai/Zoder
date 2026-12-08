import { describe, expect, it } from "vitest";
import {
  MAX_SECTION_CHARS,
  parseMarkdownSections,
  sectionContext,
} from "./markdownSections";

describe("parseMarkdownSections", () => {
  it("parses ATX headings and breadcrumbs", () => {
    const markdown = [
      "# Install",
      "",
      "intro",
      "",
      "## Windows",
      "",
      "win",
      "",
      "## Linux",
      "",
      "linux",
      "",
      "# Usage",
      "",
      "use",
    ].join("\n");

    const sections = parseMarkdownSections(markdown);

    expect(sections.map((section) => section.title)).toEqual([
      "Install",
      "Windows",
      "Linux",
      "Usage",
    ]);
    expect(sections.map((section) => section.breadcrumb)).toEqual([
      ["Install"],
      ["Install", "Windows"],
      ["Install", "Linux"],
      ["Usage"],
    ]);
    expect(sections[1].line).toBe(5);
    expect(sections[1].endLine).toBe(7);
    expect(sections[1].text).toContain("## Windows\n\nwin");
    expect(sections[0].endLine).toBe(11);
  });

  it("parses setext headings", () => {
    const markdown = "Title\n=====\n\nbody\n\nSub\n---\n\nsub";
    const sections = parseMarkdownSections(markdown);

    expect(sections.map((section) => [section.level, section.title])).toEqual([
      [1, "Title"],
      [2, "Sub"],
    ]);
    expect(sections[1].line).toBe(6);
  });

  it("ignores headings inside fenced code blocks", () => {
    const markdown = [
      "# Real",
      "",
      "```md",
      "# Not a heading",
      "```",
      "",
      "## After",
    ].join("\n");

    expect(
      parseMarkdownSections(markdown).map((section) => section.title),
    ).toEqual(["Real", "After"]);
  });

  it("disambiguates duplicate headings", () => {
    const markdown = "## Notes\n\na\n\n## Notes\n\nb";
    const sections = parseMarkdownSections(markdown);

    expect(sections.map((section) => section.id)).toEqual([
      "notes-1",
      "notes-2",
    ]);
    expect(sections[1].label).toContain("(2)");
  });
});

describe("sectionContext", () => {
  it("names the chip with the heading and line range", () => {
    const markdown = "# Install\n\nbody\n\n# Usage\n";
    const section = parseMarkdownSections(markdown)[0];
    const context = sectionContext("README.md", section);

    expect(context.name).toBe("README.md › Install:1-3");
    expect(context.text).toContain("# Install");
    expect(context.text).not.toContain("# Usage");
    expect(context.truncated).toBe(false);
  });

  it("truncates oversized sections", () => {
    const markdown = `# Big\n\n${"x".repeat(MAX_SECTION_CHARS + 10)}`;
    const section = parseMarkdownSections(markdown)[0];
    const context = sectionContext("big.md", section);

    expect(context.truncated).toBe(true);
    expect(context.text.length).toBeLessThan(MAX_SECTION_CHARS + 40);
    expect(context.text).toContain("本节已截断");
  });
});
