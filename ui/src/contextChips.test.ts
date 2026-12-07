import { describe, expect, it } from "vitest";
import {
  MAX_DIRECTORY_ENTRIES,
  directoryListing,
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
