import { describe, expect, it } from "vitest";
import { DEFAULT_SHORTCUT_COMMANDS } from "./defaults";
import { bindingFromEvent, bindingKey } from "./normalize";

describe("bindingFromEvent", () => {
  it("lowercases single-character keys and keeps punctuation as is", () => {
    expect(bindingFromEvent({ key: "N" })).toEqual({ key: "n" });
    expect(bindingFromEvent({ key: "T" })).toEqual({ key: "t" });
    expect(bindingFromEvent({ key: "," })).toEqual({ key: "," });
  });

  it("keeps named keys spelled as event.key produces them", () => {
    expect(bindingFromEvent({ key: "ArrowUp" })).toEqual({ key: "ArrowUp" });
    expect(bindingFromEvent({ key: "ArrowDown" })).toEqual({ key: "ArrowDown" });
    expect(bindingFromEvent({ key: "Escape" })).toEqual({ key: "Escape" });
    expect(bindingFromEvent({ key: "F2" })).toEqual({ key: "F2" });
  });

  it("returns null during IME composition", () => {
    expect(bindingFromEvent({ key: "n", isComposing: true })).toBeNull();
  });

  it("returns null for AltGr", () => {
    expect(bindingFromEvent({ key: "n", altGraphKey: true })).toBeNull();
  });

  it("returns null for auto-repeat", () => {
    expect(bindingFromEvent({ key: "n", repeat: true })).toBeNull();
  });

  it.each([
    "Shift",
    "Control",
    "Alt",
    "Meta",
    "AltGraph",
    "CapsLock",
    "Dead",
  ])("rejects the modifier-only or non-character key %s", (key) => {
    expect(bindingFromEvent({ key })).toBeNull();
  });

  it("ignores metaKey instead of folding it into ctrl", () => {
    expect(bindingFromEvent({ key: "n", metaKey: true })).toEqual({ key: "n" });
    expect(bindingFromEvent({ key: "n", ctrlKey: true })).toEqual({
      key: "n",
      ctrl: true,
    });
  });

  it("reads exactly the modifiers that were pressed", () => {
    expect(
      bindingFromEvent({
        key: "t",
        ctrlKey: true,
        shiftKey: true,
        altKey: true,
      }),
    ).toEqual({ key: "t", ctrl: true, shift: true, alt: true });
    expect(bindingFromEvent({ key: "t", ctrlKey: false })).toEqual({ key: "t" });
  });

  it("falls back to event.code when key is empty", () => {
    expect(bindingFromEvent({ key: "", code: "F2" })).toEqual({ key: "F2" });
    expect(bindingFromEvent({ key: "", code: "" })).toBeNull();
    expect(bindingFromEvent({ key: "" })).toBeNull();
  });

  it("prefers event.key over event.code", () => {
    expect(bindingFromEvent({ key: "n", code: "KeyN" })).toEqual({ key: "n" });
  });
});

describe("bindingKey", () => {
  it("joins modifiers in the fixed ctrl, alt, shift order", () => {
    expect(bindingKey({ key: "t", ctrl: true, shift: true })).toBe(
      "ctrl+shift+t",
    );
    expect(bindingKey({ key: ",", ctrl: true })).toBe("ctrl+,");
    expect(bindingKey({ key: "ArrowUp", alt: true })).toBe("alt+arrowup");
    expect(bindingKey({ key: "Escape" })).toBe("escape");
    expect(bindingKey({ key: "t", ctrl: true, alt: true, shift: true })).toBe(
      "ctrl+alt+shift+t",
    );
  });

  it("does not depend on the order the flags were written in", () => {
    expect(bindingKey({ key: "t", shift: true, ctrl: true })).toBe(
      bindingKey({ key: "t", ctrl: true, shift: true }),
    );
    expect(bindingKey({ key: "t", shift: true, alt: true })).toBe(
      "alt+shift+t",
    );
  });

  it("keeps different modifier sets apart", () => {
    const keys = new Set([
      bindingKey({ key: "t" }),
      bindingKey({ key: "t", ctrl: true }),
      bindingKey({ key: "t", alt: true }),
      bindingKey({ key: "t", shift: true }),
      bindingKey({ key: "t", ctrl: true, alt: true }),
      bindingKey({ key: "t", ctrl: true, alt: true, shift: true }),
    ]);
    expect(keys.size).toBe(6);
  });

  it("lowercases the key defensively, so unnormalized input groups with it", () => {
    expect(bindingKey({ key: "T" })).toBe("t");
    expect(bindingKey({ key: "T" })).toBe(bindingKey({ key: "t" }));
  });
});

describe("default bindings", () => {
  it("round-trips every DEFAULT_SHORTCUT_COMMANDS binding through an event", () => {
    const bindings = DEFAULT_SHORTCUT_COMMANDS.flatMap(
      (command) => command.defaultBindings,
    );
    expect(bindings).toHaveLength(13);

    for (const binding of bindings) {
      expect(
        bindingFromEvent({
          key: binding.key,
          ctrlKey: binding.ctrl,
          shiftKey: binding.shift,
          altKey: binding.alt,
        }),
        binding.key,
      ).toEqual(binding);
    }
  });
});
