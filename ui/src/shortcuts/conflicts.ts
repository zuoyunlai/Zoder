import { bindingKey } from "./normalize";
import type {
  BindingOverrides,
  ShortcutBinding,
  ShortcutCommandMeta,
  ShortcutScope,
} from "./types";

/** `null` override = unbound; absent override = defaultBindings. Never mutates inputs. */
export function effectiveBindings(
  command: ShortcutCommandMeta,
  overrides: BindingOverrides,
): ShortcutBinding[] {
  const override: ShortcutBinding[] | null | undefined = overrides[command.id];
  if (override === undefined) return command.defaultBindings;
  // `null` and an empty list both mean unbound; the store records "unbind" as `null`.
  return override ?? [];
}

export interface BindingConflict {
  scope: ShortcutScope;
  /** From normalize.ts, so a conflict is one canonical key, not one spelling. */
  bindingKey: string;
  /** More than one command id shares the key in this scope. */
  commandIds: string[];
}

export interface CrossScopeDuplicate {
  bindingKey: string;
  /** Every holder of the key across the scopes involved (>= 2 distinct scopes). */
  entries: Array<{ id: string; scope: ShortcutScope }>;
}

export type SetBindingOutcome =
  | { status: "ok"; overrides: BindingOverrides }
  | { status: "conflict"; occupants: ShortcutCommandMeta[] };

/** Locale-independent string order, so output does not depend on the host locale. */
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Same-scope conflicts over effective bindings. Optional `scope` filters to one scope. */
export function findConflicts(
  commands: readonly ShortcutCommandMeta[],
  overrides: BindingOverrides,
  scope?: ShortcutScope,
): BindingConflict[] {
  // Groups are keyed per scope, and the id Set collapses duplicate rows: a command
  // that lists the same key twice still counts once, so it cannot collide with itself.
  const groups = new Map<
    string,
    { scope: ShortcutScope; bindingKey: string; commandIds: Set<string> }
  >();

  for (const command of commands) {
    if (scope !== undefined && command.scope !== scope) continue;
    for (const binding of effectiveBindings(command, overrides)) {
      const key = bindingKey(binding);
      // NUL cannot appear in a scope name or a binding key, so the pair is unambiguous.
      const groupId = `${command.scope}\u0000${key}`;
      let group = groups.get(groupId);
      if (group === undefined) {
        group = { scope: command.scope, bindingKey: key, commandIds: new Set() };
        groups.set(groupId, group);
      }
      group.commandIds.add(command.id);
    }
  }

  return [...groups.values()]
    .filter((group) => group.commandIds.size > 1)
    .map((group) => ({
      scope: group.scope,
      bindingKey: group.bindingKey,
      commandIds: [...group.commandIds].sort(compareStrings),
    }))
    .sort((a, b) =>
      a.scope === b.scope
        ? compareStrings(a.bindingKey, b.bindingKey)
        : compareStrings(a.scope, b.scope),
    );
}

/** Same binding key used in two or more different scopes (allowed; settings shows a priority hint). */
export function findCrossScopeDuplicates(
  commands: readonly ShortcutCommandMeta[],
  overrides: BindingOverrides,
): CrossScopeDuplicate[] {
  const holders = new Map<string, Map<ShortcutScope, Set<string>>>();

  for (const command of commands) {
    for (const binding of effectiveBindings(command, overrides)) {
      const key = bindingKey(binding);
      let byScope = holders.get(key);
      if (byScope === undefined) {
        byScope = new Map();
        holders.set(key, byScope);
      }
      let ids = byScope.get(command.scope);
      if (ids === undefined) {
        ids = new Set();
        byScope.set(command.scope, ids);
      }
      ids.add(command.id);
    }
  }

  const duplicates: CrossScopeDuplicate[] = [];
  for (const [key, byScope] of holders) {
    if (byScope.size < 2) continue;
    const entries: Array<{ id: string; scope: ShortcutScope }> = [];
    for (const [holderScope, ids] of byScope) {
      for (const id of ids) entries.push({ id, scope: holderScope });
    }
    entries.sort((a, b) =>
      a.scope === b.scope
        ? compareStrings(a.id, b.id)
        : compareStrings(a.scope, b.scope),
    );
    duplicates.push({ bindingKey: key, entries });
  }

  return duplicates.sort((a, b) => compareStrings(a.bindingKey, b.bindingKey));
}

/**
 * Preview/commit a recording. Conflict check runs against the candidate overrides.
 * - no same-scope occupant → ok with new overrides
 * - occupants and no `replace` → status "conflict" (original overrides unchanged)
 * - occupants and `replace: true` → ok; each occupant gets `null` (unbound) in the same commit
 * Unknown `commandId` throws (programmer error; storage-level unknown ids are T004's concern).
 */
export function setBindingWithConflictCheck(
  commandId: string,
  bindings: ShortcutBinding[],
  commands: readonly ShortcutCommandMeta[],
  overrides: BindingOverrides,
  options?: { replace?: boolean },
): SetBindingOutcome {
  const command = commands.find((candidate) => candidate.id === commandId);
  if (command === undefined) {
    throw new Error(`Unknown shortcut command id: ${commandId}`);
  }

  const recordedKeys = new Set(bindings.map(bindingKey));
  // Only the command's own scope can conflict (FR-004); the command itself never does.
  const occupants = commands
    .filter(
      (candidate) =>
        candidate.id !== commandId && candidate.scope === command.scope,
    )
    .filter((candidate) =>
      effectiveBindings(candidate, overrides).some((binding) =>
        recordedKeys.has(bindingKey(binding)),
      ),
    )
    .sort((a, b) => compareStrings(a.id, b.id));

  if (occupants.length > 0 && options?.replace !== true) {
    return { status: "conflict", occupants };
  }

  const next: BindingOverrides = { ...overrides, [commandId]: [...bindings] };
  for (const occupant of occupants) {
    // Replacement unbinds instead of restoring a default; reset is a separate explicit action (R15).
    next[occupant.id] = null;
  }
  return { status: "ok", overrides: next };
}
