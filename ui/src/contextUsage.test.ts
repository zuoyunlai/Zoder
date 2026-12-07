import { describe, expect, it } from "vitest";
import { contextZone } from "./contextUsage";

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
