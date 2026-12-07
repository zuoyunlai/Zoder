import { describe, expect, it } from "vitest";
import { splitStableMarkdown } from "./markdownSplit";

describe("splitStableMarkdown", () => {
  it("keeps unterminated text in the tail", () => {
    expect(splitStableMarkdown("hello")).toEqual({
      stable: "",
      tail: "hello",
    });
  });

  it("splits at the last blank line", () => {
    expect(splitStableMarkdown("first\n\nsecond\n\nthird")).toEqual({
      stable: "first\n\nsecond\n\n",
      tail: "third",
    });
  });

  it("does not split inside a fenced code block", () => {
    const text = "before\n\n```\ncode\n\nmore\n```\n\nafter";
    expect(splitStableMarkdown(text)).toEqual({
      stable: "before\n\n```\ncode\n\nmore\n```\n\n",
      tail: "after",
    });
  });

  it("leaves an open fence in the tail", () => {
    const text = "done\n\n```\nstill typing";
    expect(splitStableMarkdown(text)).toEqual({
      stable: "done\n\n",
      tail: "```\nstill typing",
    });
  });

  it("does not split inside a tilde fenced block", () => {
    const text = "before\n\n~~~\ncode\n\nmore\n~~~\n\nafter";
    expect(splitStableMarkdown(text)).toEqual({
      stable: "before\n\n~~~\ncode\n\nmore\n~~~\n\n",
      tail: "after",
    });
  });
});
