import { describe, expect, it } from "vitest";
import { parsePatterns, patternsToText } from "./privacy";

describe("privacy rule text", () => {
  it("splits one pattern per line and drops blanks", () => {
    expect(parsePatterns(" secret-[0-9]+ \n\n internal-[A-Z]+ \r\n")).toEqual([
      "secret-[0-9]+",
      "internal-[A-Z]+",
    ]);
  });

  it("joins patterns for editing", () => {
    expect(patternsToText(["secret-[0-9]+", "internal-[A-Z]+"])).toBe(
      "secret-[0-9]+\ninternal-[A-Z]+",
    );
  });
});
