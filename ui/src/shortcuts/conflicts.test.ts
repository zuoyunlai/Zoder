import { describe, expect, it } from "vitest";
import {
  effectiveBindings,
  findConflicts,
  findCrossScopeDuplicates,
  setBindingWithConflictCheck,
  type SetBindingOutcome,
} from "./conflicts";
import type {
  BindingOverrides,
  ShortcutBinding,
  ShortcutCommandMeta,
  ShortcutScope,
} from "./types";

function command(
  id: string,
  scope: ShortcutScope,
  defaultBindings: ShortcutBinding[],
): ShortcutCommandMeta {
  return { id, labelKey: id, categoryKey: "test", defaultBindings, scope };
}

const CTRL_COMMA: ShortcutBinding = { key: ",", ctrl: true };
const CTRL_N: ShortcutBinding = { key: "n", ctrl: true };
const CTRL_K: ShortcutBinding = { key: "k", ctrl: true };
const CTRL_F: ShortcutBinding = { key: "f", ctrl: true };
const CTRL_L: ShortcutBinding = { key: "l", ctrl: true };
const CTRL_Q: ShortcutBinding = { key: "q", ctrl: true };
const CTRL_SHIFT_T: ShortcutBinding = { key: "t", ctrl: true, shift: true };
const ALT_M: ShortcutBinding = { key: "m", alt: true };

const APP_SETTINGS = command("app.settings", "global", [CTRL_COMMA]);
const SESSION_NEW = command("session.new", "global", [CTRL_N]);
const PALETTE_OPEN = command("palette.open", "global", [CTRL_K]);
const CHAT_FIND = command("chat.find", "chat", [CTRL_F]);
const CHAT_CLEAR = command("chat.clear", "chat", [CTRL_L]);
const TERMINAL_NEW_TAB = command(
  "terminal.new-tab",
  "terminal",
  [CTRL_SHIFT_T],
);

const COMMANDS: ShortcutCommandMeta[] = [
  APP_SETTINGS,
  SESSION_NEW,
  PALETTE_OPEN,
  CHAT_FIND,
  CHAT_CLEAR,
  TERMINAL_NEW_TAB,
];

function okOverrides(outcome: SetBindingOutcome): BindingOverrides {
  if (outcome.status !== "ok") {
    throw new Error("expected an ok outcome");
  }
  return outcome.overrides;
}

function conflictOccupantIds(outcome: SetBindingOutcome): string[] {
  if (outcome.status !== "conflict") {
    throw new Error("expected a conflict outcome");
  }
  return outcome.occupants.map((occupant) => occupant.id);
}

describe("effectiveBindings", () => {
  it("falls back to the defaults when no override exists", () => {
    expect(effectiveBindings(SESSION_NEW, {})).toEqual([CTRL_N]);
  });

  it("treats a null override as unbound", () => {
    expect(effectiveBindings(SESSION_NEW, { "session.new": null })).toEqual([]);
  });

  it("returns the recorded list when an override exists", () => {
    expect(
      effectiveBindings(SESSION_NEW, { "session.new": [ALT_M] }),
    ).toEqual([ALT_M]);
  });

  it("treats an empty override list as unbound", () => {
    expect(effectiveBindings(SESSION_NEW, { "session.new": [] })).toEqual([]);
  });
});

describe("findConflicts", () => {
  it("reports a default binding taken over by another command's override", () => {
    expect(findConflicts(COMMANDS, { "palette.open": [CTRL_N] })).toEqual([
      {
        scope: "global",
        bindingKey: "ctrl+n",
        commandIds: ["palette.open", "session.new"],
      },
    ]);
  });

  it("reports two overrides landing on the same key with sorted ids", () => {
    const overrides: BindingOverrides = {
      "palette.open": [CTRL_Q],
      "app.settings": [CTRL_Q],
    };
    // Reversed command order proves the ids are sorted, not taken in iteration order.
    expect(findConflicts([...COMMANDS].reverse(), overrides)).toEqual([
      {
        scope: "global",
        bindingKey: "ctrl+q",
        commandIds: ["app.settings", "palette.open"],
      },
    ]);
  });

  it("sorts same-scope conflicts by binding key when inserted in reverse order", () => {
    const overrides: BindingOverrides = {
      // app.settings lists ctrl+q first, so the ctrl+q group is inserted before ctrl+n.
      "app.settings": [CTRL_Q, CTRL_N],
      "palette.open": [CTRL_Q],
    };
    expect(findConflicts(COMMANDS, overrides)).toEqual([
      {
        scope: "global",
        bindingKey: "ctrl+n",
        commandIds: ["app.settings", "session.new"],
      },
      {
        scope: "global",
        bindingKey: "ctrl+q",
        commandIds: ["app.settings", "palette.open"],
      },
    ]);
  });

  it("clears the conflict when one side is unbound", () => {
    expect(
      findConflicts(COMMANDS, {
        "session.new": null,
        "palette.open": [CTRL_N],
      }),
    ).toEqual([]);
  });

  it("does not count re-recording a command's own binding as a conflict", () => {
    expect(findConflicts(COMMANDS, { "session.new": [CTRL_N] })).toEqual([]);
    expect(
      findConflicts(COMMANDS, { "session.new": [CTRL_N, { ...CTRL_N }] }),
    ).toEqual([]);
  });

  it("sorts conflicts by scope then binding key", () => {
    const overrides: BindingOverrides = {
      "palette.open": [CTRL_N],
      "chat.find": [CTRL_L],
    };
    expect(
      findConflicts(COMMANDS, overrides).map(
        (conflict) => `${conflict.scope}:${conflict.bindingKey}`,
      ),
    ).toEqual(["chat:ctrl+l", "global:ctrl+n"]);
  });

  it("sorts conflicts by scope when scopes are inserted in reverse order", () => {
    const TERMINAL_CLOSE = command("terminal.close", "terminal", [CTRL_Q]);
    // Declaration order puts the terminal rows first; the sort must still start with chat.
    const commands = [TERMINAL_NEW_TAB, TERMINAL_CLOSE, CHAT_FIND, CHAT_CLEAR];
    const overrides: BindingOverrides = {
      "terminal.close": [CTRL_SHIFT_T],
      "chat.find": [CTRL_L],
    };
    expect(
      findConflicts(commands, overrides).map(
        (conflict) => `${conflict.scope}:${conflict.bindingKey}`,
      ),
    ).toEqual(["chat:ctrl+l", "terminal:ctrl+shift+t"]);
  });

  it("filters to one scope when asked", () => {
    const overrides: BindingOverrides = {
      "palette.open": [CTRL_N],
      "chat.find": [CTRL_L],
    };
    expect(findConflicts(COMMANDS, overrides, "global")).toEqual([
      {
        scope: "global",
        bindingKey: "ctrl+n",
        commandIds: ["palette.open", "session.new"],
      },
    ]);
    expect(findConflicts(COMMANDS, overrides, "chat")).toEqual([
      {
        scope: "chat",
        bindingKey: "ctrl+l",
        commandIds: ["chat.clear", "chat.find"],
      },
    ]);
    expect(findConflicts(COMMANDS, overrides, "terminal")).toEqual([]);
  });

  it("ignores overrides for ids that are not registered", () => {
    expect(
      findConflicts(COMMANDS, { "ghost.command": [CTRL_N], "ghost.other": null }),
    ).toEqual([]);
  });
});

describe("findCrossScopeDuplicates", () => {
  it("allows the same key in two scopes and lists both holders", () => {
    const overrides: BindingOverrides = { "chat.find": [CTRL_N] };
    expect(findConflicts(COMMANDS, overrides)).toEqual([]);
    expect(findCrossScopeDuplicates(COMMANDS, overrides)).toEqual([
      {
        bindingKey: "ctrl+n",
        entries: [
          { id: "chat.find", scope: "chat" },
          { id: "session.new", scope: "global" },
        ],
      },
    ]);
  });

  it("lists every holder of a shared key, scopes then ids sorted", () => {
    const overrides: BindingOverrides = {
      "chat.find": [CTRL_N],
      "palette.open": [CTRL_N],
    };
    expect(findCrossScopeDuplicates(COMMANDS, overrides)).toEqual([
      {
        bindingKey: "ctrl+n",
        entries: [
          { id: "chat.find", scope: "chat" },
          { id: "palette.open", scope: "global" },
          { id: "session.new", scope: "global" },
        ],
      },
    ]);
  });

  it("sorts duplicate groups by binding key when inserted in reverse order", () => {
    const overrides: BindingOverrides = {
      // app.settings comes first, so the ctrl+q group is inserted before ctrl+n.
      "app.settings": [CTRL_Q],
      "chat.find": [CTRL_Q, CTRL_N],
    };
    expect(findCrossScopeDuplicates(COMMANDS, overrides)).toEqual([
      {
        bindingKey: "ctrl+n",
        entries: [
          { id: "chat.find", scope: "chat" },
          { id: "session.new", scope: "global" },
        ],
      },
      {
        bindingKey: "ctrl+q",
        entries: [
          { id: "chat.find", scope: "chat" },
          { id: "app.settings", scope: "global" },
        ],
      },
    ]);
  });

  it("reports nothing for keys used in a single scope", () => {
    expect(findCrossScopeDuplicates(COMMANDS, {})).toEqual([]);
    expect(
      findCrossScopeDuplicates(COMMANDS, {
        "palette.open": [CTRL_N],
        "session.new": null,
      }),
    ).toEqual([]);
  });

  it("ignores overrides for ids that are not registered", () => {
    expect(
      findCrossScopeDuplicates(COMMANDS, { "ghost.command": [CTRL_N] }),
    ).toEqual([]);
  });
});

describe("setBindingWithConflictCheck", () => {
  it("returns the occupants and leaves the input overrides unchanged", () => {
    const overrides: BindingOverrides = { "palette.open": [CTRL_K] };
    const before = structuredClone(overrides);

    const outcome = setBindingWithConflictCheck(
      "session.new",
      [CTRL_K],
      COMMANDS,
      overrides,
    );

    expect(conflictOccupantIds(outcome)).toEqual(["palette.open"]);
    expect(overrides).toEqual(before);
  });

  it("returns ok for a free binding without touching the other overrides", () => {
    const overrides: BindingOverrides = { "app.settings": [ALT_M] };
    const before = structuredClone(overrides);

    const outcome = setBindingWithConflictCheck(
      "session.new",
      [CTRL_Q],
      COMMANDS,
      overrides,
    );

    expect(okOverrides(outcome)).toEqual({
      "app.settings": [ALT_M],
      "session.new": [CTRL_Q],
    });
    expect(overrides).toEqual(before);
  });

  it("returns ok when re-recording the command's own current binding", () => {
    const outcome = setBindingWithConflictCheck(
      "session.new",
      [CTRL_N],
      COMMANDS,
      {},
    );
    expect(okOverrides(outcome)).toEqual({ "session.new": [CTRL_N] });
  });

  it("allows the same key in another scope", () => {
    const outcome = setBindingWithConflictCheck(
      "chat.find",
      [CTRL_N],
      COMMANDS,
      {},
    );
    const next = okOverrides(outcome);
    expect(findConflicts(COMMANDS, next)).toEqual([]);
    expect(findCrossScopeDuplicates(COMMANDS, next)).toHaveLength(1);
  });

  it("unbinds every occupant on replace and leaves no same-scope duplicate", () => {
    const overrides: BindingOverrides = {
      "app.settings": [CTRL_N],
      "palette.open": [CTRL_K],
    };
    const before = structuredClone(overrides);

    const outcome = setBindingWithConflictCheck(
      "palette.open",
      [CTRL_N],
      COMMANDS,
      overrides,
      { replace: true },
    );
    const next = okOverrides(outcome);

    expect(next["palette.open"]).toEqual([CTRL_N]);
    expect(next["app.settings"]).toBeNull();
    expect(next["session.new"]).toBeNull();
    expect(findConflicts(COMMANDS, next)).toEqual([]);
    // Replacing unbinds the occupant instead of restoring its default; reset stays explicit.
    expect(effectiveBindings(SESSION_NEW, next)).toEqual([]);
    expect(overrides).toEqual(before);
  });

  it("reports every occupant of the recorded key, sorted by id", () => {
    const outcome = setBindingWithConflictCheck(
      "palette.open",
      [CTRL_N],
      COMMANDS,
      { "app.settings": [CTRL_N] },
    );
    expect(conflictOccupantIds(outcome)).toEqual([
      "app.settings",
      "session.new",
    ]);
  });

  it("unbinds with an empty list even when another command holds its default", () => {
    const overrides: BindingOverrides = { "palette.open": [CTRL_N] };

    const outcome = setBindingWithConflictCheck(
      "session.new",
      [],
      COMMANDS,
      overrides,
    );
    const next = okOverrides(outcome);

    expect(effectiveBindings(SESSION_NEW, next)).toEqual([]);
    expect(next["palette.open"]).toEqual([CTRL_N]);
    expect(next).toEqual({ "palette.open": [CTRL_N], "session.new": [] });
  });

  it("copies the recorded list instead of aliasing the caller's array", () => {
    const recorded = [CTRL_Q];
    const next = okOverrides(
      setBindingWithConflictCheck("session.new", recorded, COMMANDS, {}),
    );

    recorded.push(ALT_M);

    expect(next["session.new"]).toEqual([CTRL_Q]);
  });

  it("throws for an id that is not registered", () => {
    expect(() =>
      setBindingWithConflictCheck("ghost.command", [CTRL_N], COMMANDS, {}),
    ).toThrow(/ghost\.command/);
  });
});

describe("purity", () => {
  const overrides: BindingOverrides = {
    "palette.open": [CTRL_N],
    "chat.find": [CTRL_L],
    "chat.clear": null,
  };

  it("produces deep-equal output on repeated calls", () => {
    expect(findConflicts(COMMANDS, overrides)).toEqual(
      findConflicts(COMMANDS, overrides),
    );
    expect(findCrossScopeDuplicates(COMMANDS, overrides)).toEqual(
      findCrossScopeDuplicates(COMMANDS, overrides),
    );
  });

  it("does not mutate commands or overrides", () => {
    const commandsBefore = structuredClone(COMMANDS);
    const overridesBefore = structuredClone(overrides);

    findConflicts(COMMANDS, overrides);
    findCrossScopeDuplicates(COMMANDS, overrides);
    effectiveBindings(SESSION_NEW, overrides);
    setBindingWithConflictCheck("session.new", [CTRL_N], COMMANDS, overrides, {
      replace: true,
    });

    expect(COMMANDS).toEqual(commandsBefore);
    expect(overrides).toEqual(overridesBefore);
  });
});
