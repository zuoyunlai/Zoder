import { describe, expect, it } from "vitest";

describe("smoke", () => {
  it("verifies the Vitest + jsdom setup", () => {
    expect(1 + 1).toBe(2);
  });
});
