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
}

/**
 * Registry ids the App can already run (ledger R22). A command whose action lands in
 * T008/T009/T010/T020 stays metadata-only, so neither the dispatcher nor the palette
 * can offer a row that does nothing (FR-012).
 */
const IMPLEMENTED_ACTIONS: Readonly<
  Record<string, keyof AppCommandActions | undefined>
> = {
  "app.settings": "openSettings",
  "session.new": "newSession",
  "palette.open": "togglePalette",
  "dock.terminal": "openTerminalDock",
  "sidebar.toggle": "toggleSidebar",
};

/**
 * One command definition for the palette and the dispatcher: metadata from
 * `DEFAULT_SHORTCUT_COMMANDS`, `run` from the caller. The array is rebuilt per call
 * (thirteen registry rows), so it needs no memo and is safe to call at render.
 */
export function useAppCommands(actions: AppCommandActions): ShortcutCommand[] {
  const commands: ShortcutCommand[] = [];
  for (const command of DEFAULT_SHORTCUT_COMMANDS) {
    const action = IMPLEMENTED_ACTIONS[command.id];
    if (action === undefined) continue;
    commands.push({ ...command, run: actions[action] });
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
  // effectiveBindings may return the shared `defaultBindings` array (readonly in TS, not
  // frozen): read it, never sort it (R18).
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
  };
}
