const LEGACY_PREFIX = "rustcode.";
const LEGACY_PROVIDER_PREFIX = "rustcode-";
const PREFIX = "zoder.";
const PROVIDER_PREFIX = "zoder-";

function migrateKey(key: string): string | null {
  if (!key.startsWith(LEGACY_PREFIX)) return null;
  const rest = key.slice(LEGACY_PREFIX.length);
  if (rest.startsWith(`model.${LEGACY_PROVIDER_PREFIX}`)) {
    const model = rest.slice("model.".length + LEGACY_PROVIDER_PREFIX.length);
    return `${PREFIX}model.${PROVIDER_PREFIX}${model}`;
  }
  return PREFIX + rest;
}

function migrateValue(key: string, value: string): string {
  if (
    key === `${LEGACY_PREFIX}provider` &&
    value.startsWith(LEGACY_PROVIDER_PREFIX)
  ) {
    return PROVIDER_PREFIX + value.slice(LEGACY_PROVIDER_PREFIX.length);
  }
  return value;
}

try {
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key) continue;
    const next = migrateKey(key);
    if (!next || localStorage.getItem(next) !== null) continue;
    const value = localStorage.getItem(key);
    if (value === null) continue;
    localStorage.setItem(next, migrateValue(key, value));
  }
} catch {
  // Storage may be unavailable; the app falls back to defaults.
}
