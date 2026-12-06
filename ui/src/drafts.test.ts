import { beforeEach, describe, expect, it } from "vitest";
import { loadDrafts, saveDrafts } from "./drafts";

describe("drafts", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("round-trips non-empty drafts", () => {
    saveDrafts({ a: "hello", b: "  " });

    expect(loadDrafts()).toEqual({ a: "hello" });
  });

  it("ignores invalid stored data", () => {
    localStorage.setItem("zoder.drafts", "not json");
    expect(loadDrafts()).toEqual({});

    localStorage.setItem("zoder.drafts", "[1,2]");
    expect(loadDrafts()).toEqual({});

    localStorage.setItem("zoder.drafts", JSON.stringify({ a: 1, b: "ok" }));
    expect(loadDrafts()).toEqual({ b: "ok" });
  });

  it("caps the stored draft count and total size", () => {
    const many = Object.fromEntries(
      Array.from({ length: 210 }, (_, index) => [`s${index}`, `draft ${index}`]),
    );
    saveDrafts(many);
    expect(Object.keys(loadDrafts())).toHaveLength(200);

    saveDrafts({ big: "x".repeat(150_000), tooBig: "y".repeat(150_000) });
    expect(Object.keys(loadDrafts())).toEqual(["big"]);
  });
});
