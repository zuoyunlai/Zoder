import { describe, expect, it } from "vitest";
import { DEFAULT_SHORTCUT_COMMANDS } from "./defaults";
import { ariaBinding, formatBinding } from "./format";

describe("formatBinding", () => {
  it("pins the human-readable examples", () => {
    expect(formatBinding({ key: "t", ctrl: true, shift: true })).toBe(
      "Ctrl+Shift+T",
    );
    expect(formatBinding({ key: ",", ctrl: true })).toBe("Ctrl+,");
    expect(formatBinding({ key: "F2" })).toBe("F2");
    expect(formatBinding({ key: "ArrowUp", alt: true })).toBe("Alt+ArrowUp");
    expect(formatBinding({ key: "Escape" })).toBe("Escape");
  });

  it("orders modifiers Ctrl, Alt, Shift regardless of field order", () => {
    expect(
      formatBinding({ key: "t", ctrl: true, alt: true, shift: true }),
    ).toBe("Ctrl+Alt+Shift+T");
    expect(formatBinding({ key: "t", shift: true, alt: true })).toBe(
      "Alt+Shift+T",
    );
  });

  it("uppercases single characters and leaves named keys alone", () => {
    expect(formatBinding({ key: "n" })).toBe("N");
    expect(formatBinding({ key: "," })).toBe(",");
    expect(formatBinding({ key: "ArrowDown" })).toBe("ArrowDown");
    expect(formatBinding({ key: "F2" })).toBe("F2");
  });

  it("prints only the modifiers that are set", () => {
    expect(formatBinding({ key: "t" })).toBe("T");
    expect(formatBinding({ key: "t", ctrl: true })).toBe("Ctrl+T");
  });
});

describe("ariaBinding", () => {
  it("uses ARIA modifier names", () => {
    expect(ariaBinding({ key: "t", ctrl: true, shift: true })).toBe(
      "Control+Shift+T",
    );
    expect(ariaBinding({ key: ",", ctrl: true })).toBe("Control+,");
    expect(ariaBinding({ key: "ArrowUp", alt: true })).toBe("Alt+ArrowUp");
    expect(
      ariaBinding({ key: "t", ctrl: true, alt: true, shift: true }),
    ).toBe("Control+Alt+Shift+T");
  });

  it("keeps the same key display as formatBinding", () => {
    expect(ariaBinding({ key: "t" })).toBe("T");
    expect(ariaBinding({ key: "F2" })).toBe("F2");
    expect(ariaBinding({ key: "Escape" })).toBe("Escape");
  });
});

describe("default bindings", () => {
  it("never renders Meta or Cmd on any default binding", () => {
    const bindings = DEFAULT_SHORTCUT_COMMANDS.flatMap(
      (command) => command.defaultBindings,
    );
    expect(bindings).toHaveLength(13);

    for (const binding of bindings) {
      for (const label of [formatBinding(binding), ariaBinding(binding)]) {
        expect(label, binding.key).not.toMatch(/Meta|Cmd/);
      }
    }
  });
});
