import { describe, expect, it } from "vitest";
import { harnessStatusLine } from "./harnessStatus";

describe("harness status line", () => {
  it("formats context, cost and turn count", () => {
    expect(
      harnessStatusLine(
        { used: 42_000, size: 128_000 },
        { cost: 0.0123, costKnown: true, estimated: true, messages: 3 },
      ),
    ).toBe(
      "[harness] context 33% (42k/128k) · session cost $0.0123 (est) · turns 3",
    );
  });

  it("returns null when there is nothing to report", () => {
    expect(harnessStatusLine(null, null)).toBeNull();
    expect(
      harnessStatusLine(null, {
        cost: 0,
        costKnown: false,
        estimated: false,
        messages: 0,
      }),
    ).toBeNull();
  });

  it("omits an unknown cost", () => {
    expect(
      harnessStatusLine(
        { used: 1_000, size: 10_000 },
        { cost: 0, costKnown: false, estimated: false, messages: 2 },
      ),
    ).toBe("[harness] context 10% (1k/10k) · turns 2");
  });
});
