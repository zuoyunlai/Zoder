import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SHORTCUT_COMMANDS } from "./defaults";
import type { ShortcutCommand } from "./types";
import {
  toPaletteCommand,
  useAppCommands,
  type AppCommandActions,
} from "./useAppCommands";

/** Every entry is a spy, so "the palette row ran the wrong action" is observable. */
function createActions(): AppCommandActions {
  return {
    openSettings: vi.fn(),
    newSession: vi.fn(),
    togglePalette: vi.fn(),
    toggleSidebar: vi.fn(),
    openTerminalDock: vi.fn(),
  };
}

function appCommands(actions: AppCommandActions): ShortcutCommand[] {
  return renderHook(() => useAppCommands(actions)).result.current;
}

function byId(commands: ShortcutCommand[], id: string): ShortcutCommand {
  const command = commands.find((candidate) => candidate.id === id);
  if (!command) throw new Error(`missing command ${id}`);
  return command;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useAppCommands", () => {
  it("exposes exactly the registry commands whose App action exists", () => {
    const commands = appCommands(createActions());

    expect(commands.map((command) => command.id)).toEqual([
      "app.settings",
      "session.new",
      "palette.open",
      "dock.terminal",
      "sidebar.toggle",
    ]);
  });

  it("leaves action-less registry commands out instead of emitting no-ops", () => {
    const wired = new Set(appCommands(createActions()).map((command) => command.id));
    const unwired = DEFAULT_SHORTCUT_COMMANDS.filter(
      (command) => !wired.has(command.id),
    ).map((command) => command.id);

    // These actions land in T008/T009/T010/T020; until then a row would do nothing.
    expect(unwired).toEqual([
      "chat.find",
      "dock.files",
      "session.prev",
      "session.next",
      "session.stop",
      "terminal.new-tab",
      "terminal.close-tab",
      "session.rename",
    ]);
  });

  it("binds each command to its own action, exactly once per run", () => {
    const actions = createActions();
    const commands = appCommands(actions);

    byId(commands, "app.settings").run();
    byId(commands, "session.new").run();
    byId(commands, "palette.open").run();
    byId(commands, "dock.terminal").run();
    byId(commands, "sidebar.toggle").run();

    expect(actions.openSettings).toHaveBeenCalledTimes(1);
    expect(actions.newSession).toHaveBeenCalledTimes(1);
    expect(actions.togglePalette).toHaveBeenCalledTimes(1);
    expect(actions.openTerminalDock).toHaveBeenCalledTimes(1);
    expect(actions.toggleSidebar).toHaveBeenCalledTimes(1);
  });

  it("keeps the registry metadata on the runtime commands", () => {
    const commands = appCommands(createActions());
    const settings = byId(commands, "app.settings");

    expect(settings.labelKey).toBe("设置");
    expect(settings.categoryKey).toBe("通用");
    expect(settings.defaultBindings).toEqual([{ key: ",", ctrl: true }]);
    expect(settings.scope).toBe("global");
    expect(settings.allowInInput).toBe(true);
  });
});

describe("toPaletteCommand", () => {
  it("projects metadata and the default binding", () => {
    const commands = appCommands(createActions());
    const settings = byId(commands, "app.settings");

    expect(toPaletteCommand(settings, {})).toMatchObject({
      id: "app.settings",
      title: "设置",
      section: "通用",
      keywords: ["app.settings"],
      shortcut: "Ctrl+,",
      run: settings.run,
    });
  });

  it("uses the override as the effective binding", () => {
    const commands = appCommands(createActions());

    const row = toPaletteCommand(byId(commands, "session.new"), {
      "session.new": [{ key: "m", ctrl: true }],
    });

    expect(row.shortcut).toBe("Ctrl+M");
  });

  it("omits the shortcut when the command is unbound", () => {
    const commands = appCommands(createActions());

    const row = toPaletteCommand(byId(commands, "session.new"), {
      "session.new": null,
    });

    expect(row.shortcut).toBeUndefined();
    expect(row.shortcutSearch).toBeUndefined();
  });

  it("offers the lowercase form for search", () => {
    const commands = appCommands(createActions());

    expect(toPaletteCommand(byId(commands, "app.settings"), {}).shortcutSearch).toBe(
      "ctrl+,",
    );
    expect(toPaletteCommand(byId(commands, "dock.terminal"), {}).shortcutSearch).toBe(
      "ctrl+j",
    );
  });
});
