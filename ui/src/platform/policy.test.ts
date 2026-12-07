import { afterEach, describe, expect, it } from "vitest";
import {
  capabilitiesFor,
  configurePlatformCapabilities,
  getPlatformCapabilities,
  resetPlatformCapabilities,
} from "./policy";

describe("platform capabilities", () => {
  afterEach(() => {
    resetPlatformCapabilities(true);
  });

  it("grants desktop capabilities in the app and degrades in browsers", () => {
    expect(capabilitiesFor(true)).toMatchObject({
      desktop: true,
      workspaceFiles: true,
      fileSearch: true,
      notifications: true,
      openPath: true,
      pairing: true,
      preview: true,
    });

    expect(capabilitiesFor(false)).toMatchObject({
      desktop: false,
      workspaceFiles: false,
      fileSearch: false,
      notifications: false,
      openPath: false,
      pairing: false,
      preview: false,
      voice: true,
    });
  });

  it("allows explicit capability overrides for other hosts", () => {
    configurePlatformCapabilities({ desktop: false, voice: false });

    expect(getPlatformCapabilities()).toMatchObject({
      desktop: false,
      voice: false,
    });

    resetPlatformCapabilities(true);
    expect(getPlatformCapabilities().desktop).toBe(true);
  });
});
