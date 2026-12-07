import { isTauri } from "@tauri-apps/api/core";

export interface PlatformCapabilities {
  desktop: boolean;
  workspaceFiles: boolean;
  fileSearch: boolean;
  notifications: boolean;
  openPath: boolean;
  pairing: boolean;
  localControl: boolean;
  preview: boolean;
  voice: boolean;
}

export function capabilitiesFor(desktop: boolean): PlatformCapabilities {
  return {
    desktop,
    workspaceFiles: desktop,
    fileSearch: desktop,
    notifications: desktop,
    openPath: desktop,
    pairing: desktop,
    localControl: desktop,
    preview: desktop,
    voice: true,
  };
}

let current = capabilitiesFor(isTauri());

export function getPlatformCapabilities(): PlatformCapabilities {
  return current;
}

export function usePlatformCapabilities(): PlatformCapabilities {
  return current;
}

export function configurePlatformCapabilities(
  overrides: Partial<PlatformCapabilities>,
): void {
  current = { ...current, ...overrides };
}

export function resetPlatformCapabilities(desktop = isTauri()): void {
  current = capabilitiesFor(desktop);
}
