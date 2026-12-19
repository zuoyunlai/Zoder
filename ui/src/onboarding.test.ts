import { beforeEach, describe, expect, it } from "vitest";
import {
  loadOnboarding,
  markDiscoveryWizardShown,
  resetOnboardingForTests,
} from "./onboarding";

describe("onboarding state (P1 T018 / FR-009)", () => {
  beforeEach(() => {
    localStorage.clear();
    resetOnboardingForTests();
  });

  it("starts not shown and stays shown across reloads once recorded", () => {
    expect(loadOnboarding().shown).toBe(false);
    markDiscoveryWizardShown("0.3.1");
    expect(loadOnboarding()).toEqual({ shown: true, shownAtVersion: "0.3.1" });
    // Re-reading after an upgrade keeps the device-level shown flag set.
    expect(loadOnboarding().shown).toBe(true);
  });

  it("survives corrupt storage by falling back to not shown", () => {
    localStorage.setItem("zoder.onboarding", "{broken");
    expect(loadOnboarding().shown).toBe(false);
  });
});
