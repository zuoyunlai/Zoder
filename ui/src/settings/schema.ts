export interface SettingDefinition<T> {
  defaultValue: T;
  parse(value: unknown): T | undefined;
}

export interface SettingsStore<T extends object> {
  get(): T;
  set(patch: Partial<T>): void;
  subscribe(listener: () => void): () => void;
}

export interface SettingsStoreOptions<T extends object> {
  key: string;
  version: number;
  definitions: { [K in keyof T]: SettingDefinition<T[K]> };
  migrate?: (
    values: Record<string, unknown>,
    fromVersion: number,
  ) => Partial<T> | undefined;
  legacy?: () => Partial<T>;
}

interface Envelope {
  values: Record<string, unknown>;
  version: number;
}

function readEnvelope(key: string): Envelope {
  try {
    const text = globalThis.localStorage?.getItem(key);
    if (!text) return { values: {}, version: 0 };
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") {
      return { values: {}, version: 0 };
    }
    const record = parsed as Record<string, unknown>;
    const values = record.values;
    if (!values || typeof values !== "object" || Array.isArray(values)) {
      return { values: {}, version: 0 };
    }
    return {
      values: values as Record<string, unknown>,
      version:
        typeof record.version === "number" ? Math.max(0, record.version) : 0,
    };
  } catch {
    return { values: {}, version: 0 };
  }
}

export function createSettingsStore<T extends object>(
  options: SettingsStoreOptions<T>,
): SettingsStore<T> {
  const { key, version, definitions, migrate, legacy } = options;
  const listeners = new Set<() => void>();

  function coerce(raw: Record<string, unknown>): T {
    const result: Record<string, unknown> = {};
    for (const name of Object.keys(definitions) as Array<keyof T & string>) {
      const definition = definitions[name] as SettingDefinition<unknown>;
      const parsed = definition.parse(raw[name]);
      result[name] = parsed === undefined ? definition.defaultValue : parsed;
    }
    return result as T;
  }

  const envelope = readEnvelope(key);
  let raw = envelope.values;
  if (envelope.version > 0 && envelope.version < version && migrate) {
    Object.assign(raw, migrate(raw, envelope.version) ?? {});
  }
  if (envelope.version === 0 && legacy) {
    Object.assign(raw, legacy() ?? {});
  }
  let values = coerce(raw);

  function persist() {
    try {
      globalThis.localStorage?.setItem(
        key,
        JSON.stringify({ version, values }),
      );
    } catch {
      // Storage may be unavailable or full; values still apply this session.
    }
  }

  persist();

  return {
    get: () => values,
    set(patch) {
      values = coerce({ ...values, ...patch });
      persist();
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export interface VersionedStorage<T> {
  load(): T;
  save(value: T): void;
}

export interface VersionedStorageOptions<T> {
  key: string;
  version: number;
  empty: () => T;
  parse(value: unknown): T | undefined;
  migrate?: (value: unknown, fromVersion: number) => unknown;
  storage?: Partial<Pick<Storage, "getItem" | "setItem">>;
}

export function createVersionedStorage<T>(
  options: VersionedStorageOptions<T>,
): VersionedStorage<T> {
  const { key, version, empty, parse, migrate, storage } = options;
  const backing = storage ?? globalThis.localStorage;

  function write(value: T) {
    try {
      backing?.setItem?.(key, JSON.stringify({ version, value }));
    } catch {
      // Storage may be unavailable or full; the caller keeps its in-memory copy.
    }
  }

  return {
    load() {
      let text: string | null = null;
      try {
        text = backing?.getItem?.(key) ?? null;
      } catch {
        return empty();
      }
      if (!text) return empty();

      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return empty();
      }

      const envelope =
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        typeof (parsed as Record<string, unknown>).version === "number" &&
        "value" in (parsed as Record<string, unknown>)
          ? (parsed as { version: number; value: unknown })
          : null;

      let value: unknown = envelope ? envelope.value : parsed;
      const storedVersion = envelope?.version ?? 0;
      if (storedVersion < version && migrate) {
        value = migrate(value, storedVersion);
      }

      const result = parse(value);
      if (result === undefined) return empty();
      if (storedVersion < version) write(result);
      return result;
    },
    save(value) {
      write(parse(value) ?? value);
    },
  };
}
