import { invoke } from "@tauri-apps/api/core";

const STORAGE_KEY = "zoder.installSources.v1";
const STORE_NAME = "install-sources";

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

let cache: InstallStore | null = null;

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

function parseStore(parsed: unknown): InstallStore {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return emptyStore();
  }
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
}

function readLocal(): InstallStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyStore();
    return parseStore(JSON.parse(raw));
  } catch {
    return emptyStore();
  }
}

function persistLocal(store: InstallStore): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // A full or disabled localStorage must not block the settings UI.
  }
}

function persistBackend(store: InstallStore): void {
  void invoke("write_app_store", {
    name: STORE_NAME,
    content: JSON.stringify(store),
  }).catch(() => {
    // The localStorage mirror remains available if app-data write fails.
  });
}

export async function hydrateInstallSources(): Promise<void> {
  try {
    const text = await invoke<string>("read_app_store", { name: STORE_NAME });
    const parsed: unknown = JSON.parse(text);
    const store = parseStore(parsed);
    const hasEntries =
      Object.keys(store.extensions).length > 0 ||
      Object.keys(store.apps).length > 0;
    if (hasEntries) {
      cache = store;
      persistLocal(store);
      return;
    }
    const local = readLocal();
    cache = local;
    if (
      Object.keys(local.extensions).length > 0 ||
      Object.keys(local.apps).length > 0
    ) {
      persistBackend(local);
    }
  } catch {
    cache = readLocal();
  }
}

export function resetInstallSourcesCache(): void {
  cache = null;
}

function loadStore(): InstallStore {
  return cache ?? readLocal();
}

function saveStore(store: InstallStore): void {
  cache = store;
  persistLocal(store);
  persistBackend(store);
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
  const store = { ...loadStore() };
  store[kind] = {
    ...store[kind],
    [key]: {
      hash: hash(value),
      source,
      addedAt: new Date().toISOString(),
    },
  };
  saveStore(store);
}

export function removeInstallSource(kind: InstallKind, key: string): void {
  const store = loadStore();
  if (!(key in store[kind])) return;
  const next = { ...store, [kind]: { ...store[kind] } };
  delete next[kind][key];
  saveStore(next);
}

export const INSTALL_SOURCES_KEY = STORAGE_KEY;
