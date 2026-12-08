const STORAGE_KEY = "zoder.installSources.v1";

export type InstallKind = "extensions" | "apps";

export interface InstallSourceEntry {
  hash: string;
  source: string;
  addedAt: string;
}

interface InstallStore {
  extensions: Record<string, InstallSourceEntry>;
  apps: Record<string, InstallSourceEntry>;
}

function emptyStore(): InstallStore {
  return { extensions: {}, apps: {} };
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(",")}}`;
}

function hash(value: unknown): string {
  const text = canonical(value);
  let current = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    current ^= text.charCodeAt(index);
    current = Math.imul(current, 16777619) >>> 0;
  }
  return current.toString(16).padStart(8, "0");
}

function loadStore(): InstallStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyStore();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return emptyStore();
    const record = parsed as Record<string, unknown>;
    const store = emptyStore();
    for (const kind of ["extensions", "apps"] as const) {
      const entries = record[kind];
      if (!entries || typeof entries !== "object") continue;
      for (const [key, value] of Object.entries(
        entries as Record<string, unknown>,
      )) {
        if (!value || typeof value !== "object") continue;
        const entry = value as Record<string, unknown>;
        if (
          typeof entry.hash !== "string" ||
          typeof entry.source !== "string" ||
          typeof entry.addedAt !== "string"
        ) {
          continue;
        }
        store[kind][key] = {
          hash: entry.hash,
          source: entry.source,
          addedAt: entry.addedAt,
        };
      }
    }
    return store;
  } catch {
    return emptyStore();
  }
}

function saveStore(store: InstallStore): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // A full or disabled localStorage must not block the settings UI.
  }
}

export function installSourceFor(
  kind: InstallKind,
  key: string,
): InstallSourceEntry | undefined {
  return loadStore()[kind][key];
}

export function recordInstallSource(
  kind: InstallKind,
  key: string,
  value: unknown,
  source: string,
): void {
  const store = loadStore();
  store[kind][key] = {
    hash: hash(value),
    source,
    addedAt: new Date().toISOString(),
  };
  saveStore(store);
}

export function removeInstallSource(kind: InstallKind, key: string): void {
  const store = loadStore();
  if (!(key in store[kind])) return;
  delete store[kind][key];
  saveStore(store);
}

export const INSTALL_SOURCES_KEY = STORAGE_KEY;
