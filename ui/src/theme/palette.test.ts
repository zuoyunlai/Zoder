import { beforeEach, describe, expect, it } from "vitest";
import {
  applyPalette,
  loadPalette,
  PALETTE_STORAGE_KEY,
  PALETTES,
  savePalette,
} from "./palette";

describe("theme palette", () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.palette;
  });

  it("defaults to ink with four built-in palettes", () => {
    expect(loadPalette()).toBe("ink");
    expect(PALETTES.map((item) => item.id)).toEqual([
      "ink",
      "amber",
      "forest",
      "indigo",
    ]);
    expect(PALETTES.map((item) => item.label)).toEqual([
      "墨白",
      "琥珀",
      "苔绿",
      "靛蓝",
    ]);
  });

  it("round-trips a palette and writes the data attribute", () => {
    savePalette("forest");

    expect(loadPalette()).toBe("forest");
    expect(localStorage.getItem(PALETTE_STORAGE_KEY)).toContain("forest");

    applyPalette("forest");
    expect(document.documentElement.dataset.palette).toBe("forest");
  });

  it("falls back to ink for unknown stored values", () => {
    localStorage.setItem(
      PALETTE_STORAGE_KEY,
      JSON.stringify({ version: 1, value: "neon" }),
    );

    expect(loadPalette()).toBe("ink");
  });
});
