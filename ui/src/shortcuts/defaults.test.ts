import { describe, expect, it } from "vitest";
import { DEFAULT_SHORTCUT_COMMANDS } from "./defaults";
import { SHORTCUT_SCOPES, type ShortcutBinding } from "./types";

const ID_PATTERN = /^[a-z][a-z0-9.-]*$/;

/** The commands FR-002 expects to fire from inside a text field; the rest must not. */
const INPUT_FRIENDLY_IDS: readonly string[] = [
  "app.settings",
  "chat.find",
  "dock.files",
  "dock.terminal",
  "palette.open",
  "session.new",
];

/** Written out here rather than derived from the table under test: a rename has to fail. */
const EXPECTED_IDS: readonly string[] = [
  "app.settings",
  "chat.find",
  "dock.files",
  "dock.terminal",
  "palette.open",
  "session.new",
  "session.next",
  "session.prev",
  "session.rename",
  "session.stop",
  "sidebar.toggle",
  "terminal.close-tab",
  "terminal.new-tab",
];

function bindingTuple(binding: ShortcutBinding): string {
  return [
    binding.key,
    binding.ctrl ?? false,
    binding.shift ?? false,
    binding.alt ?? false,
  ].join("|");
}

function findCommand(id: string) {
  const command = DEFAULT_SHORTCUT_COMMANDS.find(
    (candidate) => candidate.id === id,
  );
  expect(command, `${id} is missing from DEFAULT_SHORTCUT_COMMANDS`).toBeDefined();
  return command!;
}

describe("DEFAULT_SHORTCUT_COMMANDS", () => {
  it("uses FR-001 ids that are unique", () => {
    const ids = DEFAULT_SHORTCUT_COMMANDS.map((command) => command.id);
    for (const id of ids) {
      expect(id, `${id} does not match ${ID_PATTERN}`).toMatch(ID_PATTERN);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("pins the first-release table to exactly thirteen rows", () => {
    expect(DEFAULT_SHORTCUT_COMMANDS).toHaveLength(13);
    expect([...DEFAULT_SHORTCUT_COMMANDS.map((command) => command.id)].sort()).toEqual(
      [...EXPECTED_IDS].sort(),
    );
  });

  it("gives every command non-empty, unambiguous default bindings", () => {
    for (const command of DEFAULT_SHORTCUT_COMMANDS) {
      expect(command.defaultBindings.length).toBeGreaterThan(0);
      const tuples = command.defaultBindings.map(bindingTuple);
      for (const binding of command.defaultBindings) {
        expect(binding.key.trim(), `${command.id} has an empty key`).not.toBe("");
      }
      expect(new Set(tuples).size, `${command.id} repeats a binding`).toBe(
        tuples.length,
      );
    }
  });

  it("keeps same-scope bindings apart, as FR-004 requires", () => {
    const seen = new Map<string, string>();
    for (const command of DEFAULT_SHORTCUT_COMMANDS) {
      for (const binding of command.defaultBindings) {
        const key = `${command.scope}:${bindingTuple(binding)}`;
        const owner = seen.get(key);
        expect(owner, `${command.id} collides with ${owner} on ${key}`).toBeUndefined();
        seen.set(key, command.id);
      }
    }
  });

  it("scopes every row and confines input/terminal allowances", () => {
    for (const command of DEFAULT_SHORTCUT_COMMANDS) {
      expect(SHORTCUT_SCOPES).toContain(command.scope);
      if (command.allowInTerminal === true) {
        expect(command.scope, `${command.id} allows terminal input`).toBe(
          "terminal",
        );
      }
    }
    const inputFriendly = DEFAULT_SHORTCUT_COMMANDS.filter(
      (command) => command.allowInInput === true,
    ).map((command) => command.id);
    expect(inputFriendly.sort()).toEqual([...INPUT_FRIENDLY_IDS].sort());
  });

  it("keeps the bindings most likely to drift as FR-002 states them", () => {
    expect(findCommand("app.settings").defaultBindings).toEqual([
      { key: ",", ctrl: true },
    ]);
    expect(findCommand("terminal.new-tab").defaultBindings).toEqual([
      { key: "t", ctrl: true, shift: true },
    ]);
    // Bare Escape: any modifier would stop it closing the topmost dialog.
    expect(findCommand("session.stop").defaultBindings).toEqual([
      { key: "Escape" },
    ]);
    expect(findCommand("session.prev").defaultBindings).toEqual([
      { key: "ArrowUp", alt: true },
    ]);
    expect(findCommand("session.next").defaultBindings).toEqual([
      { key: "ArrowDown", alt: true },
    ]);
  });

  it("stays metadata-only, with no run action", () => {
    for (const command of DEFAULT_SHORTCUT_COMMANDS) {
      expect(Object.prototype.hasOwnProperty.call(command, "run")).toBe(false);
      expect(Object.keys(command)).not.toContain("run");
    }
  });
});
