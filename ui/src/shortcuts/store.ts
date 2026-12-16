import { useSyncExternalStore } from "react";
import { createVersionedStorage } from "../settings/schema";
import { DEFAULT_SHORTCUT_COMMANDS } from "./defaults";
import type { BindingOverrides, ShortcutBinding } from "./types";

export const KEYBINDINGS_STORAGE_KEY = "zoder.keybindings";
export const KEYBINDINGS_VERSION = 1;

export interface KeybindingsState {
  overrides: BindingOverrides;
}

/** The only ids the registry can produce; anything else in storage is a stale build. */
const KNOWN_COMMAND_IDS: ReadonlySet<string> = new Set(
  DEFAULT_SHORTCUT_COMMANDS.map((command) => command.id),
);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBinding(value: unknown): ShortcutBinding | null {
  if (!isPlainObject(value)) return null;
  const { key } = value;
  if (typeof key !== "string" || key.trim() === "") return null;
  const binding: ShortcutBinding = { key };
  for (const modifier of ["ctrl", "shift", "alt"] as const) {
    const flag = value[modifier];
    if (flag === undefined) continue;
    // A non-boolean modifier is a malformed entry, not "falsy": drop the binding.
    if (typeof flag !== "boolean") return null;
    binding[modifier] = flag;
  }
  return binding;
}

/** `null` stays explicit "unbound"; undefined means "drop this id". */
function parseOverride(
  value: unknown,
): ShortcutBinding[] | null | undefined {
  if (value === null) return null;
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((entry) => {
    const binding = parseBinding(entry);
    return binding ? [binding] : [];
  });
}

function parseState(value: unknown): KeybindingsState | undefined {
  if (!isPlainObject(value)) return undefined;
  const stored = value.overrides;
  if (!isPlainObject(stored)) return undefined;

  const overrides: BindingOverrides = {};
  for (const [id, entry] of Object.entries(stored)) {
    // Unknown ids are dropped per entry so one stale command cannot reset the rest (NFR-004).
    if (!KNOWN_COMMAND_IDS.has(id)) continue;
    const parsed = parseOverride(entry);
    if (parsed !== undefined) overrides[id] = parsed;
  }
  return { overrides };
}

/** Copies and freezes, so callers cannot mutate the live state through a snapshot. */
function freezeSnapshot(overrides: BindingOverrides): BindingOverrides {
  const frozen: BindingOverrides = {};
  for (const [id, entry] of Object.entries(overrides)) {
    let value: ShortcutBinding[] | null = null;
    if (entry !== null) {
      value = entry.map((binding) => Object.freeze({ ...binding }));
      Object.freeze(value);
    }
    // defineProperty keeps a literal "__proto__" an own key instead of the prototype setter.
    Object.defineProperty(frozen, id, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return Object.freeze(frozen);
}

const storage = createVersionedStorage<KeybindingsState>({
  key: KEYBINDINGS_STORAGE_KEY,
  version: KEYBINDINGS_VERSION,
  empty: () => ({ overrides: {} }),
  parse: parseState,
});

const listeners = new Set<() => void>();
let overrides: BindingOverrides = freezeSnapshot(storage.load().overrides);

function commit(next: BindingOverrides): void {
  overrides = freezeSnapshot(next);
  storage.save({ overrides });
  for (const listener of listeners) listener();
}

/** Stable snapshot: the same reference until a mutation changes it. */
export function getShortcutBindings(): BindingOverrides {
  return overrides;
}

export function subscribeShortcutBindings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useShortcutBindings(): BindingOverrides {
  return useSyncExternalStore(
    subscribeShortcutBindings,
    getShortcutBindings,
    getShortcutBindings,
  );
}

/** Stores an override as given: `null` and `[]` both mean unbound downstream. */
export function setBinding(
  commandId: string,
  bindings: ShortcutBinding[] | null,
): void {
  // Unknown ids are dropped exactly like at load time, so the snapshot never holds
  // a key storage would discard (and "__proto__" stays a plain string, not a write).
  if (!KNOWN_COMMAND_IDS.has(commandId)) return;
  commit({ ...overrides, [commandId]: bindings });
}

/**
 * Commits a whole override map at once, e.g. the result of
 * `setBindingWithConflictCheck` (which also unbinds the replaced commands).
 * Unknown ids are dropped like at load time; `commit` copies the bindings,
 * so later edits to `next` cannot reach the snapshot.
 */
export function applyOverrides(next: BindingOverrides): void {
  const filtered: BindingOverrides = {};
  for (const [id, entry] of Object.entries(next)) {
    // Registry ids only, so a "__proto__" key can never arrive here.
    if (!KNOWN_COMMAND_IDS.has(id)) continue;
    filtered[id] = entry;
  }
  commit(filtered);
}

export function resetBinding(commandId: string): void {
  // Absent already means "use defaults"; a no-op reset should not churn subscribers.
  // Unknown ids are absent by construction, so this is the same guard as setBinding.
  if (!Object.hasOwn(overrides, commandId)) return;
  const next: BindingOverrides = { ...overrides };
  delete next[commandId];
  commit(next);
}

export function resetAll(): void {
  if (Object.keys(overrides).length === 0) return;
  commit({});
}
