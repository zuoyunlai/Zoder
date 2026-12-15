import { describe, expect, it } from "vitest";
// @ts-expect-error the e2e helper is plain ESM without a declaration file
import { resolvePorts } from "../e2e/ports.mjs";

describe("resolvePorts (ZODER_E2E_PORT)", () => {
  it("uses the default triple when unset or blank", () => {
    expect(resolvePorts(undefined)).toEqual({
      preview: 4173,
      fake: 4399,
      bridge: 4400,
    });
    expect(resolvePorts(null)).toEqual({
      preview: 4173,
      fake: 4399,
      bridge: 4400,
    });
    expect(resolvePorts("   ")).toEqual({
      preview: 4173,
      fake: 4399,
      bridge: 4400,
    });
  });

  it("shifts all three ports from a single value", () => {
    expect(resolvePorts("4520")).toEqual({
      preview: 4520,
      fake: 4521,
      bridge: 4522,
    });
    expect(resolvePorts(" 5000 ")).toEqual({
      preview: 5000,
      fake: 5001,
      bridge: 5002,
    });
  });

  it("takes an explicit preview,fake,bridge triple in order", () => {
    expect(resolvePorts("4173,4399,4400")).toEqual({
      preview: 4173,
      fake: 4399,
      bridge: 4400,
    });
    expect(resolvePorts(" 6000 , 6001 , 6002 ")).toEqual({
      preview: 6000,
      fake: 6001,
      bridge: 6002,
    });
  });

  it("rejects shapes other than one or three ports", () => {
    expect(() => resolvePorts("4173,4399")).toThrow(
      /must be one port or three comma-separated ports/,
    );
    expect(() => resolvePorts("4173,4399,4400,4401")).toThrow(
      /must be one port or three comma-separated ports/,
    );
  });

  it("rejects invalid ports in any position", () => {
    expect(() => resolvePorts("0")).toThrow(/invalid preview port/);
    expect(() => resolvePorts("65536")).toThrow(/invalid preview port/);
    expect(() => resolvePorts("abc")).toThrow(/invalid preview port/);
    expect(() => resolvePorts("4173,abc,4400")).toThrow(
      /invalid fake agent port/,
    );
    expect(() => resolvePorts("4173,4399,99999")).toThrow(/invalid bridge port/);
  });
});
