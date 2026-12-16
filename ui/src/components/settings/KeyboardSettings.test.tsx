import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  
  screen,
  within,
} from "@testing-library/react";
import { setLanguage, translate } from "../../i18n";
import { DEFAULT_SHORTCUT_COMMANDS } from "../../shortcuts/defaults";
import { formatBinding } from "../../shortcuts/format";
import { getShortcutBindings, resetAll, setBinding } from "../../shortcuts/store";
import { KeyboardSettings } from "./KeyboardSettings";

import { renderWithShortcuts as render } from "../../test-utils";

function rowOf(commandId: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-command-id="${commandId}"]`,
  );
  expect(row, `row for ${commandId}`).not.toBeNull();
  return row as HTMLElement;
}

function visibleIds(): string[] {
  return [...document.querySelectorAll<HTMLElement>("[data-command-id]")].map(
    (row) => row.dataset.commandId ?? "",
  );
}

/**
 * Dispatches on <body> so the recording listener on window sees it in the capture
 * phase and the bubble phase is a real path (window listeners fire last and can be
 * proven not to run). Wrapped in act() because the listener lives outside React.
 */
function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    document.body.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  resetAll();
  setLanguage("zh");
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("KeyboardSettings", () => {
  it("lists every registry command with its translated labels and default binding", () => {
    render(<KeyboardSettings />);

    expect(screen.getAllByRole("listitem")).toHaveLength(
      DEFAULT_SHORTCUT_COMMANDS.length,
    );
    for (const command of DEFAULT_SHORTCUT_COMMANDS) {
      const row = rowOf(command.id);
      expect(within(row).getByText(command.labelKey)).toBeInTheDocument();
      expect(within(row).getByText(command.categoryKey)).toBeInTheDocument();
      expect(
        within(row).getByText(
          command.defaultBindings.map(formatBinding).join(" / "),
        ),
      ).toBeInTheDocument();
      expect(within(row).getByText("默认")).toBeInTheDocument();
    }
  });

  it("filters by the Chinese name and by the English translation", () => {
    render(<KeyboardSettings />);
    const search = screen.getByLabelText("搜索快捷键");

    fireEvent.change(search, { target: { value: "新建会话" } });
    expect(visibleIds()).toEqual(["session.new"]);

    act(() => setLanguage("en"));
    expect(within(rowOf("session.new")).getByText("New chat")).toBeInTheDocument();
    // The Chinese source string still matches while the UI is in English.
    expect(visibleIds()).toEqual(["session.new"]);

    fireEvent.change(search, { target: { value: "new chat" } });
    expect(visibleIds()).toEqual(["session.new"]);

    fireEvent.change(search, { target: { value: "Session" } });
    expect(visibleIds()).toEqual(DEFAULT_SHORTCUT_COMMANDS.filter(
      (command) => command.categoryKey === "会话",
    ).map((command) => command.id));

    fireEvent.change(search, { target: { value: "no such command" } });
    expect(visibleIds()).toEqual([]);
    expect(screen.getByText("No matching shortcuts")).toBeInTheDocument();
  });

  it("stores a recorded combination and marks the row as modified", () => {
    render(<KeyboardSettings />);
    fireEvent.click(within(rowOf("session.new")).getByRole("button", { name: "录制" }));

    expect(
      within(rowOf("session.new")).getByRole("button", { name: "正在录制…" }),
    ).toBeInTheDocument();
    expect(within(rowOf("session.new")).getByText("按 Escape 取消")).toBeInTheDocument();

    press({ key: "q", ctrlKey: true });

    expect(getShortcutBindings()).toEqual({
      "session.new": [{ key: "q", ctrl: true }],
    });
    const row = rowOf("session.new");
    expect(within(row).getByText("Ctrl+Q")).toBeInTheDocument();
    expect(within(row).getByText("已修改")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "录制" })).toBeInTheDocument();
    expect(within(row).queryByText("按 Escape 取消")).not.toBeInTheDocument();
  });

  it("cancels on Escape and keeps waiting on a bare modifier", () => {
    render(<KeyboardSettings />);

    fireEvent.click(within(rowOf("session.new")).getByRole("button", { name: "录制" }));
    const escape = press({ key: "Escape" });

    // Swallowed before the settings dialog's own Escape handler can close it.
    expect(escape.defaultPrevented).toBe(true);
    expect(getShortcutBindings()).toEqual({});
    expect(
      within(rowOf("session.new")).getByRole("button", { name: "录制" }),
    ).toBeInTheDocument();

    fireEvent.click(within(rowOf("session.new")).getByRole("button", { name: "录制" }));
    press({ key: "Shift" });

    expect(getShortcutBindings()).toEqual({});
    expect(
      within(rowOf("session.new")).getByRole("button", { name: "正在录制…" }),
    ).toBeInTheDocument();
  });

  it("stops recording when the search changes", () => {
    render(<KeyboardSettings />);
    fireEvent.click(within(rowOf("session.new")).getByRole("button", { name: "录制" }));

    fireEvent.change(screen.getByLabelText("搜索快捷键"), {
      target: { value: "命令面板" },
    });

    expect(visibleIds()).toEqual(["palette.open"]);
    expect(
      within(rowOf("palette.open")).getByRole("button", { name: "录制" }),
    ).toBeInTheDocument();
    const after = press({ key: "q", ctrlKey: true });
    expect(after.defaultPrevented).toBe(false);
    expect(getShortcutBindings()).toEqual({});
  });

  it("records through the single window keydown listener (NFR-002)", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const count = (calls: unknown[][]) =>
      calls.filter(([type]) => type === "keydown").length;

    const view = render(<KeyboardSettings />);
    expect(count(add.mock.calls)).toBe(1);

    add.mockClear();
    remove.mockClear();
    fireEvent.click(
      within(rowOf("session.new")).getByRole("button", { name: "录制" }),
    );
    press({ key: "q", ctrlKey: true });
    expect(getShortcutBindings()).toEqual({
      "session.new": [{ key: "q", ctrl: true }],
    });
    expect(count(add.mock.calls)).toBe(0);
    expect(count(remove.mock.calls)).toBe(0);

    // Cancel path must not register a second listener either.
    fireEvent.click(
      within(rowOf("session.new")).getByRole("button", { name: "录制" }),
    );
    press({ key: "Escape" });
    expect(count(add.mock.calls)).toBe(0);
    expect(count(remove.mock.calls)).toBe(0);

    view.unmount();
    expect(count(remove.mock.calls)).toBe(1);
  });

  it("swallows recorded keys so no other window listener sees them", () => {
    render(<KeyboardSettings />);
    fireEvent.click(within(rowOf("session.new")).getByRole("button", { name: "录制" }));

    const bubbleListener = vi.fn();
    window.addEventListener("keydown", bubbleListener);
    // Ctrl+K already belongs to the palette in the global scope, so this recording
    // ends in the conflict prompt rather than a commit: the key never reaches the
    // palette handler and the dialog never sees it.
    const captured = press({ key: "k", ctrlKey: true });
    window.removeEventListener("keydown", bubbleListener);

    expect(captured.defaultPrevented).toBe(true);
    expect(bubbleListener).not.toHaveBeenCalled();
    expect(
      within(rowOf("session.new")).getByText(/与 命令面板 冲突，要替换吗？/),
    ).toBeInTheDocument();
    expect(getShortcutBindings()).toEqual({});

    // The capture listener only lives while recording.
    fireEvent.click(within(rowOf("session.new")).getByRole("button", { name: "取消" }));
    const after = press({ key: "k", ctrlKey: true });
    expect(after.defaultPrevented).toBe(false);
  });

  it("asks before replacing a conflicting binding", () => {
    render(<KeyboardSettings />);

    fireEvent.click(within(rowOf("session.new")).getByRole("button", { name: "录制" }));
    press({ key: "b", ctrlKey: true });

    expect(
      within(rowOf("session.new")).getByText(/与 切换左侧栏 冲突，要替换吗？/),
    ).toBeInTheDocument();
    expect(getShortcutBindings()).toEqual({});

    fireEvent.click(within(rowOf("session.new")).getByRole("button", { name: "取消" }));
    expect(screen.queryByText(/冲突，要替换吗？/)).not.toBeInTheDocument();
    expect(getShortcutBindings()).toEqual({});

    fireEvent.click(within(rowOf("session.new")).getByRole("button", { name: "录制" }));
    press({ key: "b", ctrlKey: true });
    fireEvent.click(within(rowOf("session.new")).getByRole("button", { name: "替换" }));

    expect(getShortcutBindings()).toEqual({
      "session.new": [{ key: "b", ctrl: true }],
      "sidebar.toggle": null,
    });
    expect(within(rowOf("session.new")).getByText("Ctrl+B")).toBeInTheDocument();
    expect(within(rowOf("sidebar.toggle")).getByText("未绑定")).toBeInTheDocument();
  });

  it("hints when the same combination is also bound in another scope", () => {
    render(<KeyboardSettings />);
    fireEvent.click(within(rowOf("session.new")).getByRole("button", { name: "录制" }));

    // Ctrl+F belongs to chat.find (chat scope), so this commit is allowed but flagged.
    press({ key: "f", ctrlKey: true });

    expect(getShortcutBindings()).toEqual({
      "session.new": [{ key: "f", ctrl: true }],
    });
    expect(
      within(rowOf("session.new")).getByText(
        "跨作用域重复：会话（内层作用域优先）",
      ),
    ).toBeInTheDocument();
    expect(
      within(rowOf("chat.find")).getByText(
        "跨作用域重复：全局（内层作用域优先）",
      ),
    ).toBeInTheDocument();
  });

  it("shows 未绑定 for an explicitly unbound command instead of a blank", () => {
    setBinding("chat.find", null);
    render(<KeyboardSettings />);

    const row = rowOf("chat.find");
    expect(within(row).getByText("未绑定")).toBeInTheDocument();
    expect(within(row).queryByText("Ctrl+F")).not.toBeInTheDocument();
    expect(getShortcutBindings()).toEqual({ "chat.find": null });
  });

  it("resets one row directly and all rows only after confirmation", () => {
    setBinding("session.new", [{ key: "q", ctrl: true }]);
    setBinding("chat.find", null);
    render(<KeyboardSettings />);

    expect(within(rowOf("session.new")).getByText("已修改")).toBeInTheDocument();
    fireEvent.click(
      within(rowOf("session.new")).getByRole("button", { name: "恢复默认" }),
    );

    expect(within(rowOf("session.new")).getByText("默认")).toBeInTheDocument();
    expect(
      within(rowOf("session.new")).getByRole("button", { name: "恢复默认" }),
    ).toBeDisabled();
    expect(getShortcutBindings()).toEqual({ "chat.find": null });

    fireEvent.click(screen.getByRole("button", { name: "恢复全部默认" }));
    expect(screen.getByText("确认恢复全部默认？")).toBeInTheDocument();
    // The safe choice owns initial focus: Enter-Enter must not reset everything.
    expect(screen.getByRole("button", { name: "取消" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(getShortcutBindings()).toEqual({ "chat.find": null });
    expect(screen.getByRole("button", { name: "恢复全部默认" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "恢复全部默认" }));
    fireEvent.click(screen.getByRole("button", { name: "确认" }));

    expect(getShortcutBindings()).toEqual({});
    expect(screen.getByLabelText("搜索快捷键")).toHaveFocus();
    expect(within(rowOf("chat.find")).getByText("默认")).toBeInTheDocument();
  });

  it("keeps every button readable and starts recording from the keyboard", () => {
    render(<KeyboardSettings />);

    expect(screen.getByLabelText("搜索快捷键")).toBeInTheDocument();
    for (const button of screen.getAllByRole("button")) {
      const name = (
        button.getAttribute("aria-label") ?? button.textContent ?? ""
      ).trim();
      expect(name, "every button needs an accessible name").not.toBe("");
      expect(button).not.toHaveAttribute("tabindex", "-1");
    }

    const record = within(rowOf("session.new")).getByRole("button", { name: "录制" });
    record.focus();
    expect(record).toHaveFocus();
    // Enter on a native <button> dispatches click; jsdom does not synthesise it.
    fireEvent.click(record);
    press({ key: "q", ctrlKey: true });

    expect(getShortcutBindings()).toEqual({
      "session.new": [{ key: "q", ctrl: true }],
    });
  });
});

describe("KeyboardSettings in English", () => {
  it("renders the English chrome and translates every command label and category", () => {
    setLanguage("en");
    render(<KeyboardSettings />);

    expect(screen.getByText("Shortcuts")).toBeInTheDocument();
    const search = screen.getByLabelText("Search shortcuts");
    expect(search).toHaveAttribute("placeholder", "Search shortcuts");
    expect(
      screen.getByRole("button", { name: "Reset all to default" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Record" })).toHaveLength(
      DEFAULT_SHORTCUT_COMMANDS.length,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(
      DEFAULT_SHORTCUT_COMMANDS.length,
    );

    // The registry passes labelKey/categoryKey as variables, so this runtime
    // assertion is what proves both keys resolve to English (NFR-003): a missing
    // pair would fall back to the Chinese source string and fail here.
    for (const command of DEFAULT_SHORTCUT_COMMANDS) {
      const row = rowOf(command.id);
      const label = translate(command.labelKey);
      const category = translate(command.categoryKey);
      expect(label, command.labelKey).not.toBe(command.labelKey);
      expect(category, command.categoryKey).not.toBe(command.categoryKey);
      expect(within(row).getByText(label), command.labelKey).toBeInTheDocument();
      expect(within(row).getByText(category), command.categoryKey).toBeInTheDocument();
    }

    // Literal spot-checks: the loop above compares against translate(), the same
    // dictionary the component reads, so a present-but-wrong English value would
    // pass there. These strings are spelled out on purpose.
    expect(within(rowOf("session.new")).getByText("New chat")).toBeInTheDocument();
    expect(within(rowOf("session.new")).getByText("Sessions")).toBeInTheDocument();
    expect(
      within(rowOf("palette.open")).getByText("Command palette"),
    ).toBeInTheDocument();
    expect(within(rowOf("palette.open")).getByText("General")).toBeInTheDocument();
  });

  it("speaks English for status chips, conflicts and cross-scope duplicates", () => {
    setBinding("session.prev", null);
    setLanguage("en");
    render(<KeyboardSettings />);

    expect(within(rowOf("session.prev")).getByText("Unbound")).toBeInTheDocument();
    expect(within(rowOf("session.new")).getByText("Default")).toBeInTheDocument();

    // Ctrl+B belongs to sidebar.toggle in the global scope: a real conflict.
    fireEvent.click(
      within(rowOf("session.new")).getByRole("button", { name: "Record" }),
    );
    press({ key: "b", ctrlKey: true });

    expect(
      within(rowOf("session.new")).getByText(
        "Conflicts with Toggle sidebar. Replace it?",
      ),
    ).toBeInTheDocument();
    fireEvent.click(
      within(rowOf("session.new")).getByRole("button", { name: "Replace" }),
    );

    expect(within(rowOf("session.new")).getByText("Modified")).toBeInTheDocument();
    expect(within(rowOf("sidebar.toggle")).getByText("Unbound")).toBeInTheDocument();

    // Ctrl+F belongs to chat.find (chat scope): allowed in the global scope but
    // flagged, and the hint names both scopes in English.
    fireEvent.click(
      within(rowOf("session.new")).getByRole("button", { name: "Record" }),
    );
    press({ key: "f", ctrlKey: true });

    expect(getShortcutBindings()).toEqual({
      "session.new": [{ key: "f", ctrl: true }],
      "sidebar.toggle": null,
      "session.prev": null,
    });
    expect(
      within(rowOf("session.new")).getByText(
        "Also bound in another scope: Sessions; the inner scope wins.",
      ),
    ).toBeInTheDocument();
    expect(
      within(rowOf("chat.find")).getByText(
        "Also bound in another scope: Global; the inner scope wins.",
      ),
    ).toBeInTheDocument();
  });
});
