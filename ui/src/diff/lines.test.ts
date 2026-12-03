import { describe, expect, it } from "vitest";
import { computeLineDiff } from "./lines";

describe("computeLineDiff", () => {
  it("marks a replaced line as remove then add", () => {
    const result = computeLineDiff("a\nb\nc", "a\nx\nc");

    expect(result.truncated).toBe(false);
    expect(result.lines).toEqual([
      { kind: "same", text: "a", oldLine: 1, newLine: 1 },
      { kind: "remove", text: "b", oldLine: 2 },
      { kind: "add", text: "x", newLine: 2 },
      { kind: "same", text: "c", oldLine: 3, newLine: 3 },
    ]);
  });

  it("marks added lines", () => {
    const result = computeLineDiff("a\nc", "a\nb\nc");

    expect(result.lines).toEqual([
      { kind: "same", text: "a", oldLine: 1, newLine: 1 },
      { kind: "add", text: "b", newLine: 2 },
      { kind: "same", text: "c", oldLine: 2, newLine: 3 },
    ]);
  });

  it("marks removed lines", () => {
    const result = computeLineDiff("a\nb", "a");

    expect(result.lines).toEqual([
      { kind: "same", text: "a", oldLine: 1, newLine: 1 },
      { kind: "remove", text: "b", oldLine: 2 },
    ]);
  });

  it("returns only additions for a new file", () => {
    const result = computeLineDiff(undefined, "one\ntwo");

    expect(result.lines).toEqual([
      { kind: "add", text: "one", newLine: 1 },
      { kind: "add", text: "two", newLine: 2 },
    ]);
  });

  it("returns no lines for identical content", () => {
    const result = computeLineDiff("a\nb", "a\nb");

    expect(result.lines.every((line) => line.kind === "same")).toBe(true);
    expect(result.lines).toHaveLength(2);
  });

  it("truncates files above 2000 lines", () => {
    const big = Array.from({ length: 2001 }, (_, index) => `line ${index}`).join(
      "\n",
    );

    expect(computeLineDiff("a", big)).toEqual({ lines: [], truncated: true });
  });
});
