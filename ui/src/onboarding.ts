import { createVersionedStorage } from "./settings/schema";

/**
 * Discovery wizard "already shown on this device" state (P1 T018 / FR-009).
 * Stored in versioned UI storage so the modal opens automatically only once per
 * device; upgrades restart or re-open do not bring it back.
 */
export interface OnboardingState {
  shown: boolean;
  shownAtVersion?: string;
}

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
  const next: OnboardingState = {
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

export function resetOnboardingForTests(): void {
  try {
    storage.save({ shown: false });
  } catch {
    // ignore
  }
}
