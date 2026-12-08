import { describe, expect, it } from "vitest";
import { contextPercent, contextZone } from "./contextUsage";

describe("contextPercent", () => {
  it("returns null for missing or invalid usage", () => {
    expect(contextPercent(null)).toBeNull();
    expect(contextPercent(undefined)).toBeNull();
    expect(contextPercent({ used: 1, size: 0 })).toBeNull();
  });

  it("rounds and clamps the percentage", () => {
    expect(contextPercent({ used: 1, size: 4 })).toBe(25);
    expect(contextPercent({ used: 5, size: 4 })).toBe(100);
  });
});

describe("contextZone", () => {
  it("returns unknown for missing or invalid values", () => {
    expect(contextZone(null)).toBe("unknown");
    expect(contextZone(undefined)).toBe("unknown");
    expect(contextZone(Number.NaN)).toBe("unknown");
  });

  it("warns at 40% and turns critical at 60%", () => {
    expect(contextZone(0)).toBe("ok");
    expect(contextZone(39)).toBe("ok");
    expect(contextZone(40)).toBe("warning");
    expect(contextZone(59)).toBe("warning");
    expect(contextZone(60)).toBe("critical");
    expect(contextZone(100)).toBe("critical");
  });
});
