import type { Command } from "../components/CommandPalette";
import { effectiveBindings } from "./conflicts";
import { DEFAULT_SHORTCUT_COMMANDS } from "./defaults";
import { formatBinding } from "./format";
import type { BindingOverrides, ShortcutCommand } from "./types";

export interface AppCommandActions {
  openSettings: () => void;
  newSession: () => void | Promise<void>;
  togglePalette: () => void;
  toggleSidebar: () => void;
  openTerminalDock: () => void;
  stopStreaming: () => void;
  prevSession: () => void;
  nextSession: () => void;
  toggleFilesDock: () => void;
  renameSession: () => void;
}

/**
 * Per-action availability predicate (FR-012). Read lazily at dispatch and palette
 * render time, so a feature flip needs no new command array.
 */
export type AppCommandAvailability = Partial<
  Record<keyof AppCommandActions, () => boolean>
>;

/**
 * Registry ids the App can already run (ledger R22). A command whose action lands in
 * T008/T009/T010 stays metadata-only (contributed via `useShortcutScope` instead), so
 * neither the dispatcher nor the palette can offer a row that does nothing (FR-012).
 */
const IMPLEMENTED_ACTIONS: Readonly<
  Record<string, keyof AppCommandActions | undefined>
> = {
  "app.settings": "openSettings",
  "session.new": "newSession",
  "palette.open": "togglePalette",
  "dock.terminal": "openTerminalDock",
  "sidebar.toggle": "toggleSidebar",
  "session.stop": "stopStreaming",
  "session.prev": "prevSession",
  "session.next": "nextSession",
  "dock.files": "toggleFilesDock",
  "session.rename": "renameSession",
};

/**
 * One command definition for the palette and the dispatcher: metadata from
 * `DEFAULT_SHORTCUT_COMMANDS`, `run` from the caller, `isEnabled` from the caller's
 * availability map (absent for the always-available commands). The array is rebuilt
 * per call (thirteen registry rows), so it needs no memo and is safe to call at render.
 */
export function useAppCommands(
  actions: AppCommandActions,
  availability: AppCommandAvailability = {},
): ShortcutCommand[] {
  const commands: ShortcutCommand[] = [];
  for (const command of DEFAULT_SHORTCUT_COMMANDS) {
    const action = IMPLEMENTED_ACTIONS[command.id];
    if (action === undefined) continue;
    commands.push({
      ...command,
      run: actions[action],
      isEnabled: availability[action],
    });
  }
  return commands;
}

/**
 * Palette row for a command: the first effective binding (R23) becomes the hint, so
 * the palette follows user overrides and shows nothing when the command is unbound.
 */
export function toPaletteCommand(
  command: ShortcutCommand,
  overrides: BindingOverrides,
): Command {
  // effectiveBindings may return the shared, mutable `defaultBindings` array:
  // read it, never sort it (R18).
  const [binding] = effectiveBindings(command, overrides);
  const shortcut = binding === undefined ? undefined : formatBinding(binding);
  return {
    id: command.id,
    title: command.labelKey,
    section: command.categoryKey,
    keywords: [command.id],
    ...(shortcut === undefined
      ? {}
      : { shortcut, shortcutSearch: shortcut.toLowerCase() }),
    run: command.run,
    isEnabled: command.isEnabled,
  };
}
