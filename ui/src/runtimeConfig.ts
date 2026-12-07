import {
  FEATURE_DEFINITIONS,
  setFeatureEnabled,
  type FeatureId,
} from "./features";

const KNOWN_FEATURES = new Set<string>(
  FEATURE_DEFINITIONS.map((feature) => feature.id),
);
const MAX_BRANDING_CHARS = 64;

export interface RuntimeConfig {
  version: string;
  readOnly: boolean;
  workspace?: string;
  branding: { name: string };
  features: Partial<Record<FeatureId, boolean>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBranding(value: unknown): { name: string } | null {
  if (value === undefined) return { name: "Zoder" };
  if (!isRecord(value) || typeof value.name !== "string") return null;
  const name = value.name.trim();
  if (
    !name ||
    Array.from(name).length > MAX_BRANDING_CHARS ||
    /[\u0000-\u001f\u007f]/.test(name)
  ) {
    return null;
  }
  return { name };
}

export function parseRuntimeConfig(value: unknown): RuntimeConfig | null {
  if (!isRecord(value)) return null;
  if (typeof value.version !== "string" || !value.version.trim()) return null;

  const branding = parseBranding(value.branding);
  if (!branding) return null;
  if (value.readOnly !== undefined && typeof value.readOnly !== "boolean") {
    return null;
  }
  if (value.workspace !== undefined && typeof value.workspace !== "string") {
    return null;
  }

  const features: Partial<Record<FeatureId, boolean>> = {};
  if (value.features !== undefined) {
    if (!isRecord(value.features)) return null;
    for (const [id, enabled] of Object.entries(value.features)) {
      if (!KNOWN_FEATURES.has(id)) continue;
      if (typeof enabled !== "boolean") return null;
      features[id as FeatureId] = enabled;
    }
  }

  return {
    version: value.version.trim(),
    readOnly: value.readOnly === true,
    branding,
    features,
    ...(typeof value.workspace === "string"
      ? { workspace: value.workspace }
      : {}),
  };
}

export function applyRuntimeConfig(config: RuntimeConfig): void {
  for (const [id, enabled] of Object.entries(config.features)) {
    setFeatureEnabled(id as FeatureId, enabled);
  }
  if (typeof document !== "undefined") {
    document.title = config.branding.name;
  }
}

export interface FetchRuntimeConfigOptions {
  baseUrl: string;
  token?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export async function fetchRuntimeConfig({
  baseUrl,
  token,
  fetchImpl = fetch,
  timeoutMs = 1500,
}: FetchRuntimeConfigOptions): Promise<RuntimeConfig | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(new URL("/config.json", baseUrl).toString(), {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return parseRuntimeConfig(await response.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadAndApplyRuntimeConfig(
  baseUrl: string,
  token?: string,
  fetchImpl?: typeof fetch,
): Promise<RuntimeConfig | null> {
  const config = await fetchRuntimeConfig({ baseUrl, token, fetchImpl });
  if (config) applyRuntimeConfig(config);
  return config;
}
