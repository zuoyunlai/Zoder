import { describe, expect, it } from "vitest";
import {
  MAX_DIRECTORY_ENTRIES,
  MAX_SELECTION_CHARS,
  directoryAttachmentSummary,
  directoryListing,
  selectionContext,
  truncateMentionText,
} from "./contextChips";

function entry(name: string, isDir = false) {
  return { name, path: `src/${name}`, isDir };
}

describe("directoryListing", () => {
  it("marks directories and keeps the header readable", () => {
    const listing = directoryListing("src", [
      entry("components", true),
      entry("main.ts"),
    ]);
    expect(listing).toBe("Directory: src\n[dir] components\nmain.ts");
  });

  it("caps very large directories", () => {
    const entries = Array.from({ length: MAX_DIRECTORY_ENTRIES + 2 }, (_, i) =>
      entry(`file-${i}.ts`),
    );
    const listing = directoryListing("src", entries);
    expect(listing).toContain(`file-${MAX_DIRECTORY_ENTRIES - 1}.ts`);
    expect(listing).not.toContain(`file-${MAX_DIRECTORY_ENTRIES}.ts`);
    expect(listing).toContain("... 2 more entries");
  });
});

describe("directoryAttachmentSummary", () => {
  it("counts listed entries and previews them", () => {
    expect(
      directoryAttachmentSummary("Directory: src\n[dir] components\nmain.ts"),
    ).toEqual({
      count: 2,
      preview: ["[dir] components", "main.ts"],
      hidden: 0,
    });
  });

  it("adds the hidden remainder from a truncated listing", () => {
    const lines = Array.from({ length: 10 }, (_, index) => `file-${index}.ts`);
    const summary = directoryAttachmentSummary(
      ["Directory: src", ...lines, "... 190 more entries"].join("\n"),
    );

    expect(summary?.count).toBe(200);
    expect(summary?.preview).toHaveLength(8);
    expect(summary?.hidden).toBe(192);
  });

  it("returns null for text that is not a directory listing", () => {
    expect(directoryAttachmentSummary("hello")).toBeNull();
  });
});

describe("truncateMentionText", () => {
  it("keeps short text untouched", () => {
    expect(truncateMentionText("hello")).toEqual({
      text: "hello",
      truncated: false,
    });
  });

  it("reports truncation at the limit", () => {
    const text = "x".repeat(12);
    expect(truncateMentionText(text, 10)).toEqual({
      text: "x".repeat(10),
      truncated: true,
    });
  });
});

describe("selectionContext", () => {
  it("names a single-line selection by its line", () => {
    expect(selectionContext("src/a.ts", "const a = 1;", 12, 12)).toEqual({
      name: "src/a.ts:12",
      text: "const a = 1;",
      truncated: false,
    });
  });

  it("names a range and normalizes reversed lines", () => {
    expect(selectionContext("src/a.ts", "x\ny", 14, 12)).toEqual({
      name: "src/a.ts:12-14",
      text: "x\ny",
      truncated: false,
    });
  });

  it("clips oversized selections", () => {
    const text = "x".repeat(MAX_SELECTION_CHARS + 1);
    const context = selectionContext("src/a.ts", text, 1, 2);
    expect(context.truncated).toBe(true);
    expect(context.text.startsWith("x".repeat(MAX_SELECTION_CHARS))).toBe(true);
    expect(context.text).toContain("[选区已截断]");
  });
});
