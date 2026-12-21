import { beforeEach, describe, expect, it } from "vitest";
import {
  branchSeed,
  forgetBranchSeed,
  recordBranchSeed,
} from "./branchSeeds";

describe("branchSeeds", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("records and clears the inherited message count", () => {
    expect(branchSeed("s9")).toBeNull();

    recordBranchSeed("s9", 3);
    expect(branchSeed("s9")).toBe(3);

    forgetBranchSeed("s9");
    expect(branchSeed("s9")).toBeNull();
  });

  it("keeps seeds separate for colliding session ids on different backends", () => {
    recordBranchSeed("shared", 2, "alpha");
    recordBranchSeed("shared", 5, "beta");
    recordBranchSeed("shared", 1);
    expect(branchSeed("shared", "alpha")).toBe(2);
    expect(branchSeed("shared", "beta")).toBe(5);
    expect(branchSeed("shared")).toBe(1);
    forgetBranchSeed("shared", "alpha");
    expect(branchSeed("shared", "alpha")).toBeNull();
    expect(branchSeed("shared", "beta")).toBe(5);
    expect(branchSeed("shared")).toBe(1);
  });

  it("ignores invalid counts and corrupt storage", () => {
    recordBranchSeed("s9", -1);
    recordBranchSeed("", 2);
    expect(branchSeed("s9")).toBeNull();

    localStorage.setItem("zoder.branchSeeds", "not json");
    expect(branchSeed("s9")).toBeNull();
  });
});
