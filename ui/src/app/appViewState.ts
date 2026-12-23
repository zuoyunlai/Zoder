import { isRightMode, type RightMode } from "../components/RightDock";
import { createVersionedStorage } from "../settings/schema";

export interface ModeState {
  currentModeId?: string;
  availableModes?: Array<{ id: string; name: string }>;
}

export interface ModelState {
  current?: string;
  options: Array<{ value: string; name: string }>;
}

export function parseModes(value: unknown): ModeState | null {
  if (!value || typeof value !== "object") return null;
  const modes = value as ModeState;
  return Array.isArray(modes.availableModes) ? modes : null;
}

export const EFFORT_LABELS: Record<string, string> = {
  off: "默认",
  low: "低",
  medium: "中",
  high: "高",
  max: "最高",
};

export const MODE_LABELS: Record<string, string> = {
  auto: "完全权限",
  approve: "审批",
  smart_approve: "智能审批",
};

/**
 * How a backend's permission mode is shown in the composer. The built-in goose
 * backend uses Zoder's translated labels; every other backend shows the name
 * the CLI itself reported, so its mode semantics are never rewritten as goose's.
 */
export function modeOptionLabel(
  mode: { id: string; name: string },
  builtInBackend: boolean,
  t: (source: string) => string,
): string {
  if (!builtInBackend) return mode.name;
  return t(MODE_LABELS[mode.id] ?? mode.name);
}

export const LEFT_WIDTH_KEY = "zoder.layout.leftWidth";
export const RIGHT_WIDTH_KEY = "zoder.layout.rightWidth";
export const RIGHT_MODE_KEY = "zoder.layout.rightMode";

export function loadRightMode(): RightMode {
  try {
    const value = window.localStorage.getItem(RIGHT_MODE_KEY);
    if (isRightMode(value)) {
      return value;
    }
  } catch {
    // Storage may be unavailable; fall back to the home menu.
  }
  return "home";
}

function widthStorage(key: string) {
  return createVersionedStorage<number>({
    key,
    version: 1,
    empty: () => 0,
    parse: (value) =>
      typeof value === "number" && Number.isFinite(value) && value > 0
        ? value
        : undefined,
  });
}

export function loadWidth(
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = widthStorage(key).load();
  if (value > 0) return Math.min(max, Math.max(min, value));
  return fallback;
}

export function saveWidth(key: string, value: number) {
  widthStorage(key).save(Math.round(value));
}

export function parseModels(value: unknown): ModelState | null {
  if (!Array.isArray(value)) return null;
  const option = value.find(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      (item as { id?: string }).id === "model",
  ) as { currentValue?: string; options?: Array<{ value: string; name?: string }> } | undefined;
  if (!option?.options) return null;
  return {
    current: option.currentValue,
    options: option.options.map((item) => ({
      value: item.value,
      name: item.name ?? item.value,
    })),
  };
}

export function parseThinkingEffort(value: unknown): {
  current?: string;
  options: Array<{ value: string; label: string }>;
} | null {
  if (!Array.isArray(value)) return null;
  const option = value.find(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      (item as { id?: string }).id === "thinking_effort",
  ) as
    | { currentValue?: string; options?: Array<{ value: string; name?: string }> }
    | undefined;
  if (!option?.options?.length) return null;
  return {
    current: option.currentValue,
    options: option.options.map((item) => ({
      value: item.value,
      label: item.name ?? item.value,
    })),
  };
}

export interface ProviderState {
  currentValue?: string;
  options: Array<{ value: string; name: string }>;
}

export function parseProviders(value: unknown): ProviderState | null {
  if (!Array.isArray(value)) return null;
  const option = value.find(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      (item as { id?: string }).id === "provider",
  ) as { currentValue?: string; options?: Array<{ value: string; name?: string }> } | undefined;
  if (!option?.options) return null;
  return {
    currentValue: option.currentValue,
    options: option.options.map((item) => ({
      value: item.value,
      name: item.name ?? item.value,
    })),
  };
}
