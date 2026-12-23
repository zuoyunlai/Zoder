import { parseModels } from "./app/appViewState";
import { createVersionedStorage } from "./settings/schema";

/**
 * Last-known model list a backend advertised through ACP `configOptions`.
 *
 * External CLIs configure their own providers and models; Zoder cannot read
 * that configuration without starting a session. This cache keeps the models
 * each backend reported the last time a session was created or loaded, so the
 * model settings page can show them before the next session starts.
 */
export interface BackendModelOption {
  value: string;
  name: string;
}

export interface BackendModelRecord {
  models: BackendModelOption[];
  updatedAt: string;
}

type BackendModelMap = Record<string, BackendModelRecord>;

function parseMap(value: unknown): BackendModelMap | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const map: BackendModelMap = {};
  for (const [backendId, record] of Object.entries(value)) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      continue;
    }
    const { models, updatedAt } = record as {
      models?: unknown;
      updatedAt?: unknown;
    };
    if (!Array.isArray(models)) continue;
    const parsedModels: BackendModelOption[] = [];
    for (const model of models) {
      if (!model || typeof model !== "object" || Array.isArray(model)) continue;
      const { value: modelValue, name } = model as {
        value?: unknown;
        name?: unknown;
      };
      if (typeof modelValue !== "string" || !modelValue) continue;
      parsedModels.push({
        value: modelValue,
        name: typeof name === "string" && name ? name : modelValue,
      });
    }
    if (parsedModels.length === 0) continue;
    map[backendId] = {
      models: parsedModels,
      updatedAt: typeof updatedAt === "string" ? updatedAt : "",
    };
  }
  return map;
}

const storage = createVersionedStorage<BackendModelMap>({
  key: "zoder.backendModels",
  version: 1,
  empty: () => ({}),
  parse: parseMap,
});

/** Records the model options a backend's `configOptions` carries, if any. */
export function saveBackendModels(
  backendId: string,
  configOptions: unknown,
): void {
  if (!backendId) return;
  const modelState = parseModels(configOptions);
  if (!modelState || modelState.options.length === 0) return;
  const map = storage.load();
  map[backendId] = {
    models: modelState.options.map((option) => ({
      value: option.value,
      name: option.name,
    })),
    updatedAt: new Date().toISOString(),
  };
  storage.save(map);
}

export function loadBackendModels(
  backendId: string,
): BackendModelRecord | null {
  if (!backendId) return null;
  return storage.load()[backendId] ?? null;
}
