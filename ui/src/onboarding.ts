import { createVersionedStorage } from "./settings/schema";

/**
 * Discovery wizard "already shown on this device" state (P1 T018 / FR-009).
 * Stored in versioned UI storage so the modal opens automatically only once per
 * device; upgrades restart or re-open do not bring it back.
 */
export interface OnboardingState {
  shown: boolean;
  shownAtVersion?: string;
  guideShownVersion?: string;
  setupShownVersion?: string;
}

/** Version of the capability discovery guide (differentiation-visibility FR-001). */
export const CAPABILITY_GUIDE_VERSION = "2026-12-v1";
/** Version of the first-run provider setup guide (differentiation-visibility FR-006). */
export const FIRST_RUN_SETUP_VERSION = "2026-12-v1";

const STORAGE_KEY = "zoder.onboarding";

function parse(value: unknown): OnboardingState | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.shown !== "boolean") return undefined;
  return {
    shown: raw.shown,
    ...(typeof raw.shownAtVersion === "string"
      ? { shownAtVersion: raw.shownAtVersion }
      : {}),
    ...(typeof raw.guideShownVersion === "string"
      ? { guideShownVersion: raw.guideShownVersion }
      : {}),
    ...(typeof raw.setupShownVersion === "string"
      ? { setupShownVersion: raw.setupShownVersion }
      : {}),
  };
}

const storage = createVersionedStorage<OnboardingState>({
  key: STORAGE_KEY,
  version: 1,
  empty: () => ({ shown: false }),
  parse,
});

export function loadOnboarding(): OnboardingState {
  try {
    return storage.load();
  } catch {
    return { shown: false };
  }
}

export function markDiscoveryWizardShown(version?: string): OnboardingState {
  const current = loadOnboarding();
  const next: OnboardingState = {
    ...current,
    shown: true,
    ...(version ? { shownAtVersion: version } : {}),
  };
  try {
    storage.save(next);
  } catch {
    // Storage may be unavailable (quota); the in-memory flow still closes.
  }
  return next;
}

/**
 * Capability discovery guide (differentiation-visibility FR-001): shown once
 * per device for the current guide version, then remembered in the same
 * versioned envelope as the discovery wizard state.
 */
export function capabilityGuideSeen(): boolean {
  try {
    return loadOnboarding().guideShownVersion === CAPABILITY_GUIDE_VERSION;
  } catch {
    return false;
  }
}

export function markCapabilityGuideShown(): OnboardingState {
  const current = loadOnboarding();
  const next: OnboardingState = {
    ...current,
    guideShownVersion: CAPABILITY_GUIDE_VERSION,
  };
  try {
    storage.save(next);
  } catch {
    // Storage may be unavailable (quota); the in-memory flow still closes.
  }
  return next;
}

export function firstRunSetupSeen(): boolean {
  try {
    return loadOnboarding().setupShownVersion === FIRST_RUN_SETUP_VERSION;
  } catch {
    return false;
  }
}

export function markFirstRunSetupShown(): OnboardingState {
  const current = loadOnboarding();
  const next: OnboardingState = {
    ...current,
    setupShownVersion: FIRST_RUN_SETUP_VERSION,
  };
  try {
    storage.save(next);
  } catch {
    // Storage may be unavailable (quota); the in-memory flow still closes.
  }
  return next;
}

export function resetOnboardingForTests(): void {
  try {
    storage.save({ shown: false });
  } catch {
    // ignore
  }
}
