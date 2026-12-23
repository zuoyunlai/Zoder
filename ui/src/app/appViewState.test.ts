import { describe, expect, it } from "vitest";
import { modeOptionLabel } from "./appViewState";

const t = (source: string) => `T:${source}`;

describe("modeOptionLabel", () => {
  it("uses Zoder's translated labels for the built-in goose backend", () => {
    expect(modeOptionLabel({ id: "auto", name: "auto" }, true, t)).toBe(
      "T:完全权限",
    );
    expect(
      modeOptionLabel({ id: "custom", name: "Custom Mode" }, true, t),
    ).toBe("T:Custom Mode");
  });

  it("keeps the CLI-provided mode name for external backends", () => {
    expect(modeOptionLabel({ id: "auto", name: "Auto" }, false, t)).toBe(
      "Auto",
    );
    expect(
      modeOptionLabel({ id: "acceptEdits", name: "Accept Edits" }, false, t),
    ).toBe("Accept Edits");
  });
});
