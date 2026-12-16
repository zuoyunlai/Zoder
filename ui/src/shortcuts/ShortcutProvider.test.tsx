import { useState, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { DEFAULT_SHORTCUT_COMMANDS } from "./defaults";
import {
  ShortcutProvider,
  useShortcutScope,
  type ShortcutScopeOptions,
} from "./ShortcutProvider";
import { resetAll, setBinding } from "./store";
import type { ShortcutCommand, ShortcutScope } from "./types";

type CommandSpec = Partial<ShortcutCommand> & { id: string };

function command(spec: CommandSpec): ShortcutCommand {
  return {
    labelKey: spec.id,
    categoryKey: "测试",
    defaultBindings: [],
    scope: "global",
    ...spec,
    run: spec.run ?? (() => {}),
  };
}

function ScopeHost({
  scope,
  options,
  children,
}: {
  scope: ShortcutScope;
  options?: ShortcutScopeOptions;
  children?: ReactNode;
}): ReactElement {
  useShortcutScope(scope, options);
  return <>{children}</>;
}

/** A manual event, so `defaultPrevented` can be asserted after dispatch. */
function keydown(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
}

describe("ShortcutProvider", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    resetAll();
    vi.restoreAllMocks();
  });

  it("registers exactly one window keydown listener and removes it on unmount", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");

    const { unmount } = render(
      <ShortcutProvider commands={[]}>content</ShortcutProvider>,
    );

    const added = add.mock.calls.filter(([type]) => type === "keydown");
    expect(added).toHaveLength(1);
    // Bubble phase: a capture listener could see the key before components do.
    expect(added[0][2] ?? false).toBe(false);
    expect(remove.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(
      0,
    );

    unmount();

    const removed = remove.mock.calls.filter(([type]) => type === "keydown");
    expect(removed).toHaveLength(1);
    expect(removed[0][1]).toBe(added[0][1]);
  });

  it("runs a matched command once and prevents the default action", () => {
    const run = vi.fn();
    render(
      <ShortcutProvider
        commands={[
          command({
            id: "test.palette",
            defaultBindings: [{ key: "k", ctrl: true }],
            run,
          }),
        ]}
      >
        content
      </ShortcutProvider>,
    );

    const result = fireEvent.keyDown(window, { key: "k", ctrlKey: true });

    expect(run).toHaveBeenCalledTimes(1);
    expect(result).toBe(false);
  });

  it("leaves an unmatched key alone", () => {
    const run = vi.fn();
    render(
      <ShortcutProvider
        commands={[
          command({
            id: "test.palette",
            defaultBindings: [{ key: "k", ctrl: true }],
            run,
          }),
        ]}
      >
        content
      </ShortcutProvider>,
    );

    const event = keydown({ key: "z" });
    window.dispatchEvent(event);

    expect(run).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("skips keys a component already prevented", () => {
    const run = vi.fn();
    render(
      <ShortcutProvider
        commands={[
          command({
            id: "test.palette",
            defaultBindings: [{ key: "k", ctrl: true }],
            run,
          }),
        ]}
      >
        content
      </ShortcutProvider>,
    );

    const event = keydown({ key: "k", ctrlKey: true });
    event.preventDefault();
    expect(event.defaultPrevented).toBe(true);
    window.dispatchEvent(event);

    expect(run).not.toHaveBeenCalled();
  });

  it("ignores composing, repeated, AltGr and modifier-only keys", () => {
    const run = vi.fn();
    render(
      <ShortcutProvider
        commands={[
          command({
            id: "test.palette",
            defaultBindings: [{ key: "k", ctrl: true }],
            run,
          }),
        ]}
      >
        content
      </ShortcutProvider>,
    );

    const composing = keydown({ key: "k", ctrlKey: true, isComposing: true });
    window.dispatchEvent(composing);
    const repeated = keydown({ key: "k", ctrlKey: true, repeat: true });
    window.dispatchEvent(repeated);
    const altGraph = keydown({ key: "k", ctrlKey: true });
    Object.defineProperty(altGraph, "altGraphKey", { value: true });
    window.dispatchEvent(altGraph);
    const modifier = keydown({ key: "Control", ctrlKey: true });
    window.dispatchEvent(modifier);

    expect(run).not.toHaveBeenCalled();
    expect(composing.defaultPrevented).toBe(false);
    expect(repeated.defaultPrevented).toBe(false);
    expect(altGraph.defaultPrevented).toBe(false);
    expect(modifier.defaultPrevented).toBe(false);
  });

  it("gates commands on allowInInput and on Ctrl/Alt inside editable targets", () => {
    const deniedRun = vi.fn();
    const allowedRun = vi.fn();
    const bareRun = vi.fn();
    const shiftRun = vi.fn();
    render(
      <ShortcutProvider
        commands={[
          command({
            id: "test.denied",
            defaultBindings: [{ key: "k", ctrl: true }],
            run: deniedRun,
          }),
          command({
            id: "test.allowed",
            defaultBindings: [{ key: "j", ctrl: true }],
            allowInInput: true,
            run: allowedRun,
          }),
          command({
            id: "test.bare",
            defaultBindings: [{ key: "n" }],
            allowInInput: true,
            run: bareRun,
          }),
          command({
            id: "test.shift",
            defaultBindings: [{ key: "n", shift: true }],
            allowInInput: true,
            run: shiftRun,
          }),
        ]}
      >
        <input data-testid="text" />
      </ShortcutProvider>,
    );
    const input = screen.getByTestId("text");

    const denied = fireEvent.keyDown(input, { key: "k", ctrlKey: true });
    expect(deniedRun).not.toHaveBeenCalled();
    expect(denied).toBe(true);

    const allowed = fireEvent.keyDown(input, { key: "j", ctrlKey: true });
    expect(allowedRun).toHaveBeenCalledTimes(1);
    expect(allowed).toBe(false);

    // Typing must reach the field: no gated command runs and nothing is prevented.
    const bare = fireEvent.keyDown(input, { key: "n" });
    expect(bareRun).not.toHaveBeenCalled();
    expect(bare).toBe(true);

    const shifted = fireEvent.keyDown(input, { key: "n", shiftKey: true });
    expect(shiftRun).not.toHaveBeenCalled();
    expect(shifted).toBe(true);
  });

  it("matches input-scope commands only in editable targets", () => {
    const inputRun = vi.fn();
    const globalRun = vi.fn();
    render(
      <ShortcutProvider
        commands={[
          command({
            id: "input.expand",
            scope: "input",
            defaultBindings: [{ key: "m", ctrl: true }],
            allowInInput: true,
            run: inputRun,
          }),
          command({
            id: "global.thing",
            defaultBindings: [{ key: "m", ctrl: true }],
            run: globalRun,
          }),
        ]}
      >
        <input data-testid="text" />
        <div data-testid="plain" />
      </ShortcutProvider>,
    );

    fireEvent.keyDown(screen.getByTestId("text"), { key: "m", ctrlKey: true });
    expect(inputRun).toHaveBeenCalledTimes(1);
    expect(globalRun).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByTestId("plain"), { key: "m", ctrlKey: true });
    expect(globalRun).toHaveBeenCalledTimes(1);
    expect(inputRun).toHaveBeenCalledTimes(1);
  });

  it("stops dispatch inside a terminal after terminal-scope commands", () => {
    const globalRun = vi.fn();
    const escapeRun = vi.fn();
    const terminalRun = vi.fn();
    render(
      <ShortcutProvider
        commands={[
          command({
            id: "global.palette",
            defaultBindings: [{ key: "k", ctrl: true }],
            run: globalRun,
          }),
          command({
            id: "global.stop",
            defaultBindings: [{ key: "Escape" }],
            run: escapeRun,
          }),
          command({
            id: "terminal.new-tab",
            scope: "terminal",
            defaultBindings: [{ key: "t", ctrl: true, shift: true }],
            allowInTerminal: true,
            run: terminalRun,
          }),
        ]}
      >
        <div data-shortcut-scope="terminal">
          <textarea data-testid="flagged" />
        </div>
        <div className="xterm">
          <textarea data-testid="xterm" />
        </div>
      </ShortcutProvider>,
    );

    for (const id of ["flagged", "xterm"]) {
      const target = screen.getByTestId(id);

      const palette = fireEvent.keyDown(target, { key: "k", ctrlKey: true });
      expect(globalRun).not.toHaveBeenCalled();
      expect(palette).toBe(true);

      const stop = fireEvent.keyDown(target, { key: "Escape" });
      expect(escapeRun).not.toHaveBeenCalled();
      expect(stop).toBe(true);

      // Terminal control keys stay with xterm.
      const copy = fireEvent.keyDown(target, { key: "c", ctrlKey: true });
      expect(copy).toBe(true);

      const tab = fireEvent.keyDown(target, {
        key: "t",
        ctrlKey: true,
        shiftKey: true,
      });
      expect(tab).toBe(false);
    }

    expect(terminalRun).toHaveBeenCalledTimes(2);
    expect(globalRun).not.toHaveBeenCalled();
    expect(escapeRun).not.toHaveBeenCalled();
  });

  it("needs allowInTerminal before a contributed terminal command intercepts", () => {
    const unflaggedRun = vi.fn();
    const flaggedRun = vi.fn();
    render(
      <ShortcutProvider commands={[]}>
        <div data-shortcut-scope="terminal">
          <textarea data-testid="term" />
        </div>
        <ScopeHost
          scope="terminal"
          options={{
            commands: [
              command({
                id: "terminal.unflagged",
                scope: "terminal",
                defaultBindings: [
                  { key: "t", ctrl: true, shift: true },
                  { key: "j", ctrl: true },
                ],
                run: unflaggedRun,
              }),
              command({
                id: "terminal.flagged",
                scope: "terminal",
                defaultBindings: [{ key: "t", ctrl: true, shift: true }],
                allowInTerminal: true,
                run: flaggedRun,
              }),
            ],
          }}
        />
      </ShortcutProvider>,
    );
    const target = screen.getByTestId("term");

    // Matching binding but no opt-in: the key stays with xterm.
    const own = keydown({ key: "j", ctrlKey: true });
    target.dispatchEvent(own);
    expect(unflaggedRun).not.toHaveBeenCalled();
    expect(own.defaultPrevented).toBe(false);

    // Same binding, opted-in sibling still runs: the filter is not a broken binding.
    const shared = keydown({ key: "t", ctrlKey: true, shiftKey: true });
    target.dispatchEvent(shared);
    expect(unflaggedRun).not.toHaveBeenCalled();
    expect(flaggedRun).toHaveBeenCalledTimes(1);
    expect(shared.defaultPrevented).toBe(true);
  });

  it("gives Escape to the top dialog entry only, across re-renders", () => {
    const bottomEscape = vi.fn();
    const topEscape = vi.fn();
    function Bottom(): ReactElement {
      const [clicks, setClicks] = useState(0);
      useShortcutScope("dialog", { onEscape: bottomEscape });
      return (
        <button type="button" onClick={() => setClicks(clicks + 1)}>
          bottom {clicks}
        </button>
      );
    }
    render(
      <ShortcutProvider commands={[]}>
        <Bottom />
        <ScopeHost scope="dialog" options={{ onEscape: topEscape }} />
      </ShortcutProvider>,
    );

    // A lower entry re-rendering must not move it above the top layer.
    fireEvent.click(screen.getByRole("button", { name: /bottom/ }));
    const prevented = fireEvent.keyDown(window, { key: "Escape" });

    expect(topEscape).toHaveBeenCalledTimes(1);
    expect(bottomEscape).not.toHaveBeenCalled();
    expect(prevented).toBe(false);
  });

  it("blocks a global Escape command while a dialog without onEscape is open", () => {
    const stopRun = vi.fn();
    render(
      <ShortcutProvider
        commands={[
          command({
            id: "global.stop",
            defaultBindings: [{ key: "Escape" }],
            run: stopRun,
          }),
        ]}
      >
        <ScopeHost scope="dialog" />
      </ShortcutProvider>,
    );

    const prevented = fireEvent.keyDown(window, { key: "Escape" });

    expect(stopRun).not.toHaveBeenCalled();
    expect(prevented).toBe(true);
  });

  it("ignores a disabled dialog entry", () => {
    const bottomEscape = vi.fn();
    const topEscape = vi.fn();
    render(
      <ShortcutProvider commands={[]}>
        <ScopeHost scope="dialog" options={{ onEscape: bottomEscape }} />
        <ScopeHost
          scope="dialog"
          options={{ onEscape: topEscape, isEnabled: () => false }}
        />
      </ShortcutProvider>,
    );

    fireEvent.keyDown(window, { key: "Escape" });

    expect(bottomEscape).toHaveBeenCalledTimes(1);
    expect(topEscape).not.toHaveBeenCalled();
  });

  it("lets a dialog declare a global command passthrough", () => {
    const paletteRun = vi.fn();
    const otherRun = vi.fn();
    function Dialog(): ReactElement {
      useShortcutScope("dialog", { passthrough: ["palette.open"] });
      return <input aria-label="field" />;
    }
    render(
      <ShortcutProvider
        commands={[
          command({
            id: "palette.open",
            defaultBindings: [{ key: "k", ctrl: true }],
            allowInInput: true,
            run: paletteRun,
          }),
          command({
            id: "global.other",
            defaultBindings: [{ key: "j", ctrl: true }],
            allowInInput: true,
            run: otherRun,
          }),
        ]}
      >
        <Dialog />
      </ShortcutProvider>,
    );
    const input = screen.getByLabelText("field");

    const allowed = fireEvent.keyDown(input, { key: "k", ctrlKey: true });
    expect(paletteRun).toHaveBeenCalledTimes(1);
    expect(allowed).toBe(false);

    const blocked = fireEvent.keyDown(input, { key: "j", ctrlKey: true });
    expect(otherRun).not.toHaveBeenCalled();
    expect(blocked).toBe(true);
  });

  it("keeps a controlled input inside a dialog usable", () => {
    const paletteRun = vi.fn();
    function Dialog(): ReactElement {
      const [value, setValue] = useState("");
      useShortcutScope("dialog", {});
      return (
        <input
          aria-label="field"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      );
    }
    render(
      <ShortcutProvider
        commands={[
          command({
            id: "global.palette",
            defaultBindings: [{ key: "k", ctrl: true }],
            allowInInput: true,
            run: paletteRun,
          }),
        ]}
      >
        <Dialog />
      </ShortcutProvider>,
    );
    const input = screen.getByLabelText("field");

    const palette = fireEvent.keyDown(input, { key: "k", ctrlKey: true });
    expect(paletteRun).not.toHaveBeenCalled();
    expect(palette).toBe(true);

    const typed = keydown({ key: "a" });
    input.dispatchEvent(typed);
    expect(typed.defaultPrevented).toBe(false);

    fireEvent.change(input, { target: { value: "abc" } });
    expect(input).toHaveValue("abc");
  });

  it("dispatches chat commands only while a chat scope is mounted", () => {
    const meta = DEFAULT_SHORTCUT_COMMANDS.find(
      (candidate) => candidate.id === "chat.find",
    );
    expect(meta).toBeDefined();
    const baseRun = vi.fn();
    const base: ShortcutCommand = { ...meta!, run: baseRun };

    const { rerender } = render(
      <ShortcutProvider commands={[base]}>content</ShortcutProvider>,
    );

    const withoutChat = fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(baseRun).not.toHaveBeenCalled();
    expect(withoutChat).toBe(true);

    rerender(
      <ShortcutProvider commands={[base]}>
        <ScopeHost scope="chat" />
      </ShortcutProvider>,
    );

    const withChat = fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(baseRun).toHaveBeenCalledTimes(1);
    expect(withChat).toBe(false);

    const contributedRun = vi.fn();
    rerender(
      <ShortcutProvider commands={[base]}>
        <ScopeHost scope="chat" options={{ commands: [{ ...base, run: contributedRun }] }} />
      </ShortcutProvider>,
    );

    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(contributedRun).toHaveBeenCalledTimes(1);
    expect(baseRun).toHaveBeenCalledTimes(1);
  });

  it("matches global and contributed commands inside the file tree", () => {
    const globalRun = vi.fn();
    const contributedRun = vi.fn();
    render(
      <ShortcutProvider
        commands={[
          command({
            id: "global.dock",
            defaultBindings: [{ key: "g", ctrl: true }],
            run: globalRun,
          }),
        ]}
      >
        <div data-shortcut-scope="fileTree">
          <button type="button" data-testid="tree-item">
            item
          </button>
        </div>
        <ScopeHost
          scope="fileTree"
          options={{
            commands: [
              command({
                id: "fileTree.rename",
                scope: "fileTree",
                defaultBindings: [{ key: "e" }],
                run: contributedRun,
              }),
            ],
          }}
        />
      </ShortcutProvider>,
    );
    const item = screen.getByTestId("tree-item");

    const global = fireEvent.keyDown(item, { key: "g", ctrlKey: true });
    expect(globalRun).toHaveBeenCalledTimes(1);
    expect(global).toBe(false);

    const tree = fireEvent.keyDown(item, { key: "e" });
    expect(contributedRun).toHaveBeenCalledTimes(1);
    expect(tree).toBe(false);
    expect(globalRun).toHaveBeenCalledTimes(1);
  });

  it("resolves bindings through the overrides store", () => {
    const run = vi.fn();
    render(
      <ShortcutProvider
        commands={[
          command({
            id: "session.new",
            defaultBindings: [{ key: "n", ctrl: true }],
            run,
          }),
        ]}
      >
        content
      </ShortcutProvider>,
    );

    expect(fireEvent.keyDown(window, { key: "g", ctrlKey: true })).toBe(true);
    act(() => setBinding("session.new", [{ key: "g", ctrl: true }]));

    // The default binding is replaced, the new one fires, the listener is unchanged.
    expect(fireEvent.keyDown(window, { key: "n", ctrlKey: true })).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(window, { key: "g", ctrlKey: true })).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("skips a disabled command and keeps scanning", () => {
    const firstRun = vi.fn();
    const secondRun = vi.fn();
    render(
      <ShortcutProvider
        commands={[
          command({
            id: "test.first",
            defaultBindings: [{ key: "k", ctrl: true }],
            isEnabled: () => false,
            run: firstRun,
          }),
          command({
            id: "test.second",
            defaultBindings: [{ key: "k", ctrl: true }],
            run: secondRun,
          }),
        ]}
      >
        content
      </ShortcutProvider>,
    );

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });

    expect(firstRun).not.toHaveBeenCalled();
    expect(secondRun).toHaveBeenCalledTimes(1);
  });

  it("resolves dialog > terminal > chat > global for one binding", () => {
    const dialogRun = vi.fn();
    const terminalRun = vi.fn();
    const chatRun = vi.fn();
    const globalRun = vi.fn();
    const binding = [{ key: "t", ctrl: true, shift: true }];
    const commands = [
      command({
        id: "global.thing",
        defaultBindings: binding,
        run: globalRun,
      }),
      command({
        id: "terminal.new-tab",
        scope: "terminal",
        defaultBindings: binding,
        allowInTerminal: true,
        run: terminalRun,
      }),
      command({
        id: "chat.find",
        scope: "chat",
        defaultBindings: binding,
        run: chatRun,
      }),
    ];
    const dialogCommand = command({
      id: "dialog.confirm",
      scope: "dialog",
      defaultBindings: binding,
      run: dialogRun,
    });

    function Harness({
      dialog,
      terminal,
      chat,
    }: {
      dialog: boolean;
      terminal: boolean;
      chat: boolean;
    }): ReactElement {
      return (
        <ShortcutProvider commands={commands}>
          {dialog ? (
            <ScopeHost
              scope="dialog"
              options={{ commands: [dialogCommand] }}
            />
          ) : null}
          {chat ? <ScopeHost scope="chat" /> : null}
          {terminal ? (
            <div data-shortcut-scope="terminal">
              <textarea data-testid="term" />
            </div>
          ) : (
            <div data-testid="plain" />
          )}
        </ShortcutProvider>
      );
    }

    const { rerender } = render(
      <Harness dialog terminal chat />,
    );
    fireEvent.keyDown(screen.getByTestId("term"), {
      key: "t",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(dialogRun).toHaveBeenCalledTimes(1);
    expect(terminalRun).not.toHaveBeenCalled();
    expect(chatRun).not.toHaveBeenCalled();
    expect(globalRun).not.toHaveBeenCalled();

    rerender(<Harness dialog={false} terminal chat />);
    fireEvent.keyDown(screen.getByTestId("term"), {
      key: "t",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(terminalRun).toHaveBeenCalledTimes(1);
    expect(chatRun).not.toHaveBeenCalled();
    expect(globalRun).not.toHaveBeenCalled();

    rerender(<Harness dialog={false} terminal={false} chat />);
    fireEvent.keyDown(screen.getByTestId("plain"), {
      key: "t",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(chatRun).toHaveBeenCalledTimes(1);
    expect(globalRun).not.toHaveBeenCalled();

    rerender(<Harness dialog={false} terminal={false} chat={false} />);
    fireEvent.keyDown(screen.getByTestId("plain"), {
      key: "t",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(globalRun).toHaveBeenCalledTimes(1);
  });

  it("throws when a scope is declared outside the provider", () => {
    function Orphan(): null {
      useShortcutScope("global");
      return null;
    }
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => render(<Orphan />)).toThrow(/ShortcutProvider/);
  });
});
