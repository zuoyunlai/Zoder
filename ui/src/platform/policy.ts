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

let overrides: Partial<PlatformCapabilities> | null = null;

export function getPlatformCapabilities(): PlatformCapabilities {
  return { ...capabilitiesFor(isTauri()), ...(overrides ?? {}) };
}

export function usePlatformCapabilities(): PlatformCapabilities {
  return getPlatformCapabilities();
}

export function configurePlatformCapabilities(
  values: Partial<PlatformCapabilities>,
): void {
  overrides = { ...(overrides ?? {}), ...values };
}

export function resetPlatformCapabilities(): void {
  overrides = null;
}
