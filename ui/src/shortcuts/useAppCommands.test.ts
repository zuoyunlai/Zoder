import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SHORTCUT_COMMANDS } from "./defaults";
import type { ShortcutCommand } from "./types";
import {
  toPaletteCommand,
  useAppCommands,
  type AppCommandActions,
  type AppCommandAvailability,
} from "./useAppCommands";

/** Every entry is a spy, so "the palette row ran the wrong action" is observable. */
function createActions(): AppCommandActions {
  return {
    openSettings: vi.fn(),
    newSession: vi.fn(),
    togglePalette: vi.fn(),
    toggleSidebar: vi.fn(),
    openTerminalDock: vi.fn(),
    stopStreaming: vi.fn(),
    prevSession: vi.fn(),
    nextSession: vi.fn(),
    toggleFilesDock: vi.fn(),
    renameSession: vi.fn(),
  };
}

function appCommands(
  actions: AppCommandActions,
  availability?: AppCommandAvailability,
): ShortcutCommand[] {
  return renderHook(() => useAppCommands(actions, availability)).result.current;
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
      "dock.files",
      "sidebar.toggle",
      "session.prev",
      "session.next",
      "session.stop",
      "session.rename",
    ]);
  });

  it("leaves action-less registry commands out instead of emitting no-ops", () => {
    const wired = new Set(appCommands(createActions()).map((command) => command.id));
    const unwired = DEFAULT_SHORTCUT_COMMANDS.filter(
      (command) => !wired.has(command.id),
    ).map((command) => command.id);

    // These actions land in T008/T009; they are wired in their own components
    // via useShortcutScope, so the App-level dispatcher skips them.
    expect(unwired).toEqual([
      "chat.find",
      "terminal.new-tab",
      "terminal.close-tab",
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
    byId(commands, "session.stop").run();
    byId(commands, "session.prev").run();
    byId(commands, "session.next").run();
    byId(commands, "dock.files").run();
    byId(commands, "session.rename").run();

    expect(actions.openSettings).toHaveBeenCalledTimes(1);
    expect(actions.newSession).toHaveBeenCalledTimes(1);
    expect(actions.togglePalette).toHaveBeenCalledTimes(1);
    expect(actions.openTerminalDock).toHaveBeenCalledTimes(1);
    expect(actions.toggleSidebar).toHaveBeenCalledTimes(1);
    expect(actions.stopStreaming).toHaveBeenCalledTimes(1);
    expect(actions.prevSession).toHaveBeenCalledTimes(1);
    expect(actions.nextSession).toHaveBeenCalledTimes(1);
    expect(actions.toggleFilesDock).toHaveBeenCalledTimes(1);
    expect(actions.renameSession).toHaveBeenCalledTimes(1);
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

describe("useAppCommands availability", () => {
  it("binds the gate lazily, so a flipped flag is observed without a new array", () => {
    let enabled = false;
    const commands = appCommands(createActions(), {
      openTerminalDock: () => enabled,
    });
    const terminal = byId(commands, "dock.terminal");
    const gate = terminal.isEnabled;
    if (gate === undefined) throw new Error("dock.terminal has no gate");

    expect(gate()).toBe(false);
    enabled = true;
    expect(gate()).toBe(true);
  });

  it("leaves the commands without a supplied gate ungated", () => {
    const commands = appCommands(createActions(), {
      openTerminalDock: () => true,
    });

    // Only the Terminal feature and the T020 actions have gates; the remaining
    // commands are always available, so an invented predicate would wrongly disable them.
    expect(byId(commands, "app.settings").isEnabled).toBeUndefined();
    expect(byId(commands, "session.new").isEnabled).toBeUndefined();
    expect(byId(commands, "palette.open").isEnabled).toBeUndefined();
    expect(byId(commands, "sidebar.toggle").isEnabled).toBeUndefined();
    expect(byId(commands, "dock.files").isEnabled).toBeUndefined();
  });

  it("is ungated when no availability map is passed at all", () => {
    const commands = appCommands(createActions());

    expect(byId(commands, "dock.terminal").isEnabled).toBeUndefined();
    expect(byId(commands, "session.prev").isEnabled).toBeUndefined();
    expect(byId(commands, "session.next").isEnabled).toBeUndefined();
    expect(byId(commands, "dock.files").isEnabled).toBeUndefined();
    expect(byId(commands, "session.rename").isEnabled).toBeUndefined();
  });

  it("gates session.prev and session.next from the availability map", () => {
    let canPrev = false;
    let canNext = false;
    const commands = appCommands(createActions(), {
      prevSession: () => canPrev,
      nextSession: () => canNext,
    });

    const prevGate = byId(commands, "session.prev").isEnabled;
    const nextGate = byId(commands, "session.next").isEnabled;
    if (!prevGate || !nextGate) throw new Error("gates must be bound");

    expect(prevGate()).toBe(false);
    expect(nextGate()).toBe(false);
    canPrev = true;
    canNext = true;
    expect(prevGate()).toBe(true);
    expect(nextGate()).toBe(true);
  });

  it("gates session.rename from the availability map", () => {
    let hasSession = false;
    const commands = appCommands(createActions(), {
      renameSession: () => hasSession,
    });

    const gate = byId(commands, "session.rename").isEnabled;
    if (!gate) throw new Error("session.rename must have a gate");

    expect(gate()).toBe(false);
    hasSession = true;
    expect(gate()).toBe(true);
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

  it("copies the availability gate so the palette can hide the row", () => {
    const commands = appCommands(createActions(), {
      openTerminalDock: () => false,
    });

    const terminalRow = toPaletteCommand(byId(commands, "dock.terminal"), {});
    expect(terminalRow.isEnabled?.()).toBe(false);
    // No gate supplied: the row must stay ungated rather than read as disabled.
    expect(
      toPaletteCommand(byId(commands, "app.settings"), {}).isEnabled,
    ).toBeUndefined();
  });
});
