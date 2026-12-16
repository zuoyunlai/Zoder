import { describe, expect, it } from "vitest";
import { DEFAULT_SHORTCUT_COMMANDS } from "./defaults";
import { ariaBinding, formatBinding, labeledBindingHint } from "./format";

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

describe("labeledBindingHint", () => {
  it("appends a single combo to the label", () => {
    expect(
      labeledBindingHint("新建会话", [{ key: "n", ctrl: true }], "未绑定"),
    ).toBe("新建会话 (Ctrl+N)");
    expect(labeledBindingHint("重命名", [{ key: "F2" }], "未绑定")).toBe(
      "重命名 (F2)",
    );
  });

  it("joins several bindings with a slash", () => {
    expect(
      labeledBindingHint(
        "文件",
        [
          { key: "e", ctrl: true, shift: true },
          { key: "f", alt: true },
        ],
        "未绑定",
      ),
    ).toBe("文件 (Ctrl+Shift+E / Alt+F)");
  });

  it("falls back to the caller's unbound text for empty bindings", () => {
    expect(labeledBindingHint("终端", [], "未绑定")).toBe("终端 (未绑定)");
    expect(labeledBindingHint("Terminal", [], "Unbound")).toBe(
      "Terminal (Unbound)",
    );
  });

  it("never renders Meta or Cmd", () => {
    for (const command of DEFAULT_SHORTCUT_COMMANDS) {
      const hint = labeledBindingHint(
        command.labelKey,
        command.defaultBindings,
        "未绑定",
      );
      expect(hint, command.id).not.toMatch(/Meta|Cmd|⌘/);
    }
  });
});

describe("default bindings", () => {
  it("never renders Meta or Cmd on any default binding", () => {
    const bindings = DEFAULT_SHORTCUT_COMMANDS.flatMap(
      (command) => command.defaultBindings,
    );
    expect(bindings).toHaveLength(13);

    for (const binding of bindings) {
      // Windows-first labels: no Meta, no ⌘, no "Cmd"/"Command" spelling (FR-006).
      expect(formatBinding(binding), binding.key).not.toMatch(
        /Cmd|⌘|Meta|Command/,
      );

      const aria = ariaBinding(binding);
      expect(aria, binding.key).not.toMatch(/Meta/);
      expect(aria, binding.key).not.toMatch(/⌘|Cmd|Command/);
      // The ARIA modifier vocabulary is Control/Alt/Shift only.
      if (binding.ctrl === true) {
        expect(aria, binding.key).toMatch(/^Control(\+|$)/);
        expect(aria, binding.key).not.toContain("Ctrl");
      }
    }
  });
});
