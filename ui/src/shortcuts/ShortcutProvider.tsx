import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { effectiveBindings } from "./conflicts";
import { bindingFromEvent, bindingKey } from "./normalize";
import { useShortcutBindings } from "./store";
import type {
  BindingOverrides,
  ShortcutBinding,
  ShortcutCommand,
  ShortcutScope,
} from "./types";

export interface ShortcutScopeOptions {
  /** Called for Escape when this entry is the top dialog layer. */
  onEscape?: () => void;
  /** Entry participates only while this returns true. Read at event time. */
  isEnabled?: () => boolean;
  /** Commands owned by this component (e.g. chat.find's run in ChatPane, terminal.* in TerminalPanel). */
  commands?: ShortcutCommand[];
  /** Base command ids that stay dispatchable while this dialog layer is modal. */
  passthrough?: readonly string[];
}

export interface ShortcutProviderProps {
  commands: ShortcutCommand[];
  children: ReactNode;
}

interface ScopeEntry {
  scope: ShortcutScope;
  options?: ShortcutScopeOptions;
}

interface ScopeRegistry {
  /** Mount order: the last mounted entry is the top of the stack. */
  entries: ScopeEntry[];
  /** Ephemeral key receiver used while a shortcut is being recorded. */
  recorder: { current: ((event: KeyboardEvent) => void) | null };
  add(entry: ScopeEntry): void;
  remove(entry: ScopeEntry): void;
}

interface DispatchState {
  commands: readonly ShortcutCommand[];
  overrides: BindingOverrides;
}

const ShortcutScopeContext = createContext<ScopeRegistry | null>(null);

function createScopeRegistry(): ScopeRegistry {
  const entries: ScopeEntry[] = [];
  return {
    entries,
    recorder: { current: null },
    add(entry) {
      // Position is fixed at mount; a re-render must never move an entry in the stack.
      if (!entries.includes(entry)) entries.push(entry);
    },
    remove(entry) {
      const index = entries.indexOf(entry);
      if (index !== -1) entries.splice(index, 1);
    },
  };
}

/** xterm keeps DOM focus in an inner textarea, so this is checked before "editable". */
const TERMINAL_SELECTOR = "[data-shortcut-scope='terminal'], .xterm";
const EDITABLE_SELECTOR = "input, textarea, select";
const FILE_TREE_SELECTOR = "[data-shortcut-scope='fileTree']";

function isTerminalTarget(target: Element): boolean {
  return target.closest(TERMINAL_SELECTOR) !== null;
}

function isEditableTarget(target: Element): boolean {
  if (target.closest(EDITABLE_SELECTOR) !== null) return true;
  // contenteditable is still matched by attribute because not every engine fills in
  // `isContentEditable` (jsdom reports undefined; WebView2 fills it).
  return (
    (target as HTMLElement).isContentEditable === true ||
    target.closest("[contenteditable]") !== null
  );
}

function isFileTreeTarget(target: Element): boolean {
  return target.closest(FILE_TREE_SELECTOR) !== null;
}

function isEntryEnabled(entry: ScopeEntry): boolean {
  return entry.options?.isEnabled?.() !== false;
}

/** Topmost enabled entry of a scope; disabled entries are invisible to dispatch. */
function topEnabledEntry(
  entries: readonly ScopeEntry[],
  scope: ShortcutScope,
): ScopeEntry | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.scope === scope && isEntryEnabled(entry)) return entry;
  }
  return null;
}

/**
 * A scope owner supplies the behaviour, the registry supplies the metadata: ids,
 * effective bindings and scope stay the ones from `defaults.ts` so rebinding works.
 */
function withContribution(
  base: ShortcutCommand | undefined,
  contributed: ShortcutCommand,
): ShortcutCommand {
  if (base === undefined) return contributed;
  return {
    ...base,
    run: contributed.run,
    isEnabled: contributed.isEnabled ?? base.isEnabled,
  };
}

/** Contributed commands of every enabled entry of `scope`; the topmost entry wins by id. */
function contributedCommands(
  entries: readonly ScopeEntry[],
  scope: ShortcutScope,
  baseById: ReadonlyMap<string, ShortcutCommand>,
): Map<string, ShortcutCommand> {
  const contributed = new Map<string, ShortcutCommand>();
  for (const entry of entries) {
    if (entry.scope !== scope || !isEntryEnabled(entry)) continue;
    for (const command of entry.options?.commands ?? []) {
      contributed.set(
        command.id,
        withContribution(baseById.get(command.id), command),
      );
    }
  }
  return contributed;
}

/**
 * Commands a scope layer may dispatch. Base order is kept (first enabled match wins),
 * contributed ids replace the base rows they own and append when the registry lacks them.
 */
function layerCommands(
  scope: ShortcutScope,
  base: readonly ShortcutCommand[],
  baseById: ReadonlyMap<string, ShortcutCommand>,
  entries: readonly ScopeEntry[],
): ShortcutCommand[] {
  const contributed = contributedCommands(entries, scope, baseById);
  const commands: ShortcutCommand[] = [];
  const taken = new Set<string>();
  for (const command of base) {
    if (command.scope !== scope) continue;
    taken.add(command.id);
    commands.push(contributed.get(command.id) ?? command);
  }
  for (const [id, command] of contributed) {
    if (!taken.has(id)) commands.push(command);
  }
  return commands;
}

/**
 * First command in array order that is bound to `key`, enabled, and allowed for the target.
 * `editable` is where FR-010 applies: opt-in plus Ctrl/Alt, so typing is never swallowed.
 */
function findMatch(
  candidates: readonly ShortcutCommand[],
  key: string,
  overrides: BindingOverrides,
  editable: boolean,
): ShortcutCommand | null {
  for (const command of candidates) {
    let matched: ShortcutBinding | undefined;
    // effectiveBindings may return the shared, mutable `defaultBindings` array:
    // read only, never sort (R18).
    for (const binding of effectiveBindings(command, overrides)) {
      if (bindingKey(binding) === key) {
        matched = binding;
        break;
      }
    }
    if (matched === undefined) continue;
    if (command.isEnabled?.() === false) continue;
    if (editable) {
      if (command.allowInInput !== true) continue;
      if (matched.ctrl !== true && matched.alt !== true) continue;
    }
    return command;
  }
  return null;
}

function execute(command: ShortcutCommand, event: KeyboardEvent): void {
  // Fire-and-forget: awaiting here would make dispatch async (NFR-001).
  void command.run();
  event.preventDefault();
}

function dispatchKeyDown(
  event: KeyboardEvent,
  registry: ScopeRegistry,
  state: { current: DispatchState },
): void {
  // Recording owns the keyboard while active, before any command or dialog sees it.
  const recorder = registry.recorder.current;
  if (recorder !== null) {
    recorder(event);
    return;
  }
  // A component that already handled the key must not be handled twice (FR-009).
  if (event.defaultPrevented) return;
  const binding = bindingFromEvent(event);
  if (binding === null) return;
  const key = bindingKey(binding);

  const target = event.target instanceof Element ? event.target : null;
  const inTerminal = target !== null && isTerminalTarget(target);
  const editable = target !== null && !inTerminal && isEditableTarget(target);
  const inFileTree = target !== null && isFileTreeTarget(target);

  const { commands, overrides } = state.current;
  const entries = registry.entries;
  const baseById = new Map(commands.map((command) => [command.id, command]));

  // 1. Modal layer: only the top enabled dialog may handle keys while it is open (R20).
  const dialog = topEnabledEntry(entries, "dialog");
  if (dialog !== null) {
    if (binding.key === "Escape") {
      // Escape closes the topmost layer only, and never reaches base commands (FR-003).
      const onEscape = dialog.options?.onEscape;
      if (onEscape !== undefined) {
        onEscape();
        event.preventDefault();
      }
      return;
    }
    const contributed = (dialog.options?.commands ?? []).map((command) =>
      withContribution(baseById.get(command.id), command),
    );
    for (const id of dialog.options?.passthrough ?? []) {
      const base = baseById.get(id);
      if (base !== undefined) contributed.push(base);
    }
    const command = findMatch(contributed, key, overrides, editable);
    if (command !== null) execute(command, event);
    return;
  }

  // 2. Terminal: only terminal-scope commands that opted in may intercept, so a command
  // that never declared `allowInTerminal` cannot swallow xterm keys; misses stay with
  // xterm (FR-011).
  if (inTerminal) {
    const terminalCommands = layerCommands(
      "terminal",
      commands,
      baseById,
      entries,
    ).filter((command) => command.allowInTerminal === true);
    const command = findMatch(terminalCommands, key, overrides, false);
    if (command !== null) execute(command, event);
    return;
  }

  // 3. Chat -> input -> fileTree -> global; the first match wins.
  const scopes: ShortcutScope[] = [];
  if (topEnabledEntry(entries, "chat") !== null) scopes.push("chat");
  if (editable) scopes.push("input");
  if (inFileTree) scopes.push("fileTree");
  scopes.push("global");

  for (const scope of scopes) {
    const command = findMatch(
      layerCommands(scope, commands, baseById, entries),
      key,
      overrides,
      editable,
    );
    if (command !== null) {
      execute(command, event);
      return;
    }
  }
  // Unmatched keys fall through untouched: no preventDefault, no state update (NFR-001).
}

export function ShortcutProvider({
  commands,
  children,
}: ShortcutProviderProps): ReactElement {
  const [registry] = useState(createScopeRegistry);
  const overrides = useShortcutBindings();
  // Latest props for the single listener; it is registered once and never re-created.
  const state = useRef<DispatchState>({ commands, overrides });
  useLayoutEffect(() => {
    state.current = { commands, overrides };
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      dispatchKeyDown(event, registry, state);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [registry]);

  return (
    <ShortcutScopeContext.Provider value={registry}>
      {children}
    </ShortcutScopeContext.Provider>
  );
}

/**
 * Declares that the calling component owns `scope` while mounted. The entry is pushed
 * on mount and popped on unmount, so stack order is mount order.
 */
export function useShortcutScope(
  scope: ShortcutScope,
  options?: ShortcutScopeOptions,
): void {
  const registry = useContext(ShortcutScopeContext);
  const entryRef = useRef<ScopeEntry | null>(null);
  const entry: ScopeEntry = entryRef.current ?? { scope, options };
  entryRef.current = entry;

  useLayoutEffect(() => {
    // Options are re-read on every commit so the handler never sees a stale closure.
    entry.scope = scope;
    entry.options = options;
  });

  useLayoutEffect(() => {
    if (registry === null) return;
    registry.add(entry);
    return () => registry.remove(entry);
  }, [registry, entry]);

  if (registry === null) {
    throw new Error(
      "useShortcutScope must be called inside a ShortcutProvider",
    );
  }
}

/**
 * Routes recorded keydowns through the provider's single window listener.
 * While active no command or dialog handles keys, and no second window listener
 * is added (NFR-002).
 */
export function useShortcutRecorder(
  active: boolean,
  handler: ((event: KeyboardEvent) => void) | null,
): void {
  const registry = useContext(ShortcutScopeContext);
  const handlerRef = useRef(handler);
  useLayoutEffect(() => {
    handlerRef.current = handler;
  });
  useLayoutEffect(() => {
    if (registry === null) {
      throw new Error(
        "useShortcutRecorder must be called inside a ShortcutProvider",
      );
    }
    if (!active || handlerRef.current === null) return;
    const listener = (event: KeyboardEvent) => {
      handlerRef.current?.(event);
    };
    registry.recorder.current = listener;
    return () => {
      if (registry.recorder.current === listener) {
        registry.recorder.current = null;
      }
    };
  }, [registry, active]);
}
