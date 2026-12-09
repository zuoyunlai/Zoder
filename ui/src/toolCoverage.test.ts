import { describe, expect, it } from "vitest";
import { missingToolNames } from "./toolCoverage";

describe("missingToolNames", () => {
  it("returns plain names absent from the available set", () => {
    const available = new Set(["read", "write"]);
    expect(
      missingToolNames(
        ["read", "missing", "Bash(git:*)", "mcp__server__tool"],
        available,
      ),
    ).toEqual(["missing", "mcp__server__tool"]);
  });

  it("skips patterns and reports nothing when tools are unknown", () => {
    expect(missingToolNames(["Bash(git:*)"], new Set(["read"]))).toEqual([]);
    expect(missingToolNames(["anything"], null)).toEqual([]);
  });
});
