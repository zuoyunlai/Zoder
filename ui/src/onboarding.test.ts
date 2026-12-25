import { beforeEach, describe, expect, it } from "vitest";
import {
  capabilityGuideSeen,
  firstRunSetupSeen,
  markCapabilityGuideShown,
  markFirstRunSetupShown,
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

  it("remembers the capability guide independently of the discovery wizard", () => {
    expect(capabilityGuideSeen()).toBe(false);
    markCapabilityGuideShown();
    expect(capabilityGuideSeen()).toBe(true);
    // The two one-time prompts keep their own state in the same envelope.
    expect(loadOnboarding().shown).toBe(false);
    markDiscoveryWizardShown("0.5.0");
    expect(capabilityGuideSeen()).toBe(true);
    expect(loadOnboarding().shown).toBe(true);
    expect(loadOnboarding().shownAtVersion).toBe("0.5.0");
  });

  it("remembers the first-run setup guide once", () => {
    expect(firstRunSetupSeen()).toBe(false);
    markFirstRunSetupShown();
    expect(firstRunSetupSeen()).toBe(true);
    expect(capabilityGuideSeen()).toBe(false);
    expect(loadOnboarding().shown).toBe(false);
  });
});
