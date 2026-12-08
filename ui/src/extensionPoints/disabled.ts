import { createVersionedStorage } from "../settings/schema";
import { extensionRegistry } from "./registry";

const STORAGE_KEY = "zoder.extensionPoints.disabled";

const storage = createVersionedStorage<string[]>({
  key: STORAGE_KEY,
  version: 1,
  empty: () => [],
  parse(value) {
    if (!Array.isArray(value)) return undefined;
    return value
      .filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      )
      .map((id) => id.trim());
  },
});

export function loadDisabledExtensions(): readonly string[] {
  const ids = storage.load();
  extensionRegistry.setDisabled(ids);
  return extensionRegistry.disabled();
}

export function setExtensionDisabled(
  id: string,
  disabled: boolean,
): readonly string[] {
  const next = new Set(extensionRegistry.disabled());
  if (disabled) {
    next.add(id);
  } else {
    next.delete(id);
  }
  const ids = [...next].sort();
  extensionRegistry.setDisabled(ids);
  storage.save(ids);
  return ids;
}

loadDisabledExtensions();
