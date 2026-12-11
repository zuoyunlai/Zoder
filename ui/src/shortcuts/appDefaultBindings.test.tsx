import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { ShortcutProvider, useShortcutScope } from "./ShortcutProvider";
import { resetAll } from "./store";
import {
  useAppCommands,
  type AppCommandActions,
  type AppCommandAvailability,
} from "./useAppCommands";

interface AppDefaultBinding {
  id: string;
  key: string;
  ctrl: boolean;
  shift: boolean;
  action: keyof AppCommandActions;
}

/**
 * The six registry ids the app root can already run (FR-002, R22/R25). This
 * harness pins key -> action for them at the root provider shape; the real
 * `App.tsx` mount is covered by e2e (FR-013, AC-013).
 */
const APP_DEFAULT_BINDINGS: readonly AppDefaultBinding[] = [
  {
    id: "app.settings",
    key: ",",
    ctrl: true,
    shift: false,
    action: "openSettings",
  },
  {
    id: "session.new",
    key: "n",
    ctrl: true,
    shift: false,
    action: "newSession",
  },
  {
    id: "palette.open",
    key: "k",
    ctrl: true,
    shift: false,
    action: "togglePalette",
  },
  {
    id: "dock.terminal",
    key: "j",
    ctrl: true,
    shift: false,
    action: "openTerminalDock",
  },
  {
    id: "sidebar.toggle",
    key: "b",
    ctrl: true,
    shift: false,
    action: "toggleSidebar",
  },
  // FR-002: bare Escape stops the running turn; its gate is exercised below.
  {
    id: "session.stop",
    key: "Escape",
    ctrl: false,
    shift: false,
    action: "stopStreaming",
  },
];

function createActions() {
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

type Actions = ReturnType<typeof createActions>;

/** Every action call in one number: proves a key ran no second command. */
function totalCalls(actions: Actions): number {
  return Object.values(actions).reduce(
    (total, spy) => total + spy.mock.calls.length,
    0,
  );
}

/** The shape `App.tsx` renders: one `useAppCommands` instance at the root provider. */
function AppRoot({
  actions,
  availability,
  children,
}: {
  actions: Actions;
  availability?: AppCommandAvailability;
  children?: ReactNode;
}): ReactElement {
  const commands = useAppCommands(actions, availability);
  return (
    <ShortcutProvider commands={commands}>
      {children}
      <div />
    </ShortcutProvider>
  );
}

/** An open dialog layer, so the Escape precedence rule can be observed (FR-003/R20). */
function DialogLayer({ onEscape }: { onEscape: () => void }): null {
  useShortcutScope("dialog", { onEscape });
  return null;
}

/** A manual event, so `defaultPrevented` can be asserted after dispatch. */
function keydown(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
}

describe("app default bindings at the root provider", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    resetAll();
    vi.restoreAllMocks();
  });

  it.each(APP_DEFAULT_BINDINGS)(
    "runs $id exactly once for its default combo and prevents the default",
    (binding) => {
      const actions = createActions();
      render(<AppRoot actions={actions} />);

      const event = keydown({
        key: binding.key,
        ctrlKey: binding.ctrl,
        shiftKey: binding.shift,
      });
      window.dispatchEvent(event);

      // One run for the combo and no second command: a duplicated provider
      // listener or a second matching row would show up as two calls.
      expect(actions[binding.action]).toHaveBeenCalledTimes(1);
      expect(totalCalls(actions)).toBe(1);
      expect(event.defaultPrevented).toBe(true);
    },
  );

  it("runs the same action twice for two identical keydowns", () => {
    const actions = createActions();
    render(<AppRoot actions={actions} />);

    window.dispatchEvent(keydown({ key: "k", ctrlKey: true }));
    window.dispatchEvent(keydown({ key: "k", ctrlKey: true }));

    // Each event dispatches independently: no de-duplication, no stale binding.
    expect(actions.togglePalette).toHaveBeenCalledTimes(2);
    expect(totalCalls(actions)).toBe(2);
  });

  it.each(APP_DEFAULT_BINDINGS)(
    "leaves $id alone when Shift or Alt is added",
    (binding) => {
      const actions = createActions();
      render(<AppRoot actions={actions} />);

      // None of the five defaults declares Shift or Alt, so the exact key differs
      // and the press must stay unhandled, including Alt (AltGr is typing, FR-009).
      const shifted = keydown({
        key: binding.key,
        ctrlKey: true,
        shiftKey: true,
      });
      window.dispatchEvent(shifted);
      const withAlt = keydown({
        key: binding.key,
        ctrlKey: true,
        altKey: true,
      });
      window.dispatchEvent(withAlt);

      expect(totalCalls(actions)).toBe(0);
      expect(shifted.defaultPrevented).toBe(false);
      expect(withAlt.defaultPrevented).toBe(false);
    },
  );

  it("leaves a non-default combo untouched", () => {
    const actions = createActions();
    render(<AppRoot actions={actions} />);

    const event = keydown({ key: "p", ctrlKey: true });
    window.dispatchEvent(event);

    expect(totalCalls(actions)).toBe(0);
    expect(event.defaultPrevented).toBe(false);
  });

  it("swallows nothing for Ctrl+J while the terminal gate is closed", () => {
    const actions = createActions();
    const { rerender } = render(
      <AppRoot
        actions={actions}
        availability={{ openTerminalDock: () => false }}
      />,
    );

    // FR-012/AC-012: the Terminal feature is off, so the default combo is not a
    // match at all — no run and no preventDefault (NFR-001).
    const closed = keydown({ key: "j", ctrlKey: true });
    window.dispatchEvent(closed);

    expect(actions.openTerminalDock).not.toHaveBeenCalled();
    expect(totalCalls(actions)).toBe(0);
    expect(closed.defaultPrevented).toBe(false);

    // Same element, flipped gate: the provider's latest-props ref picks the
    // command up again without remounting the listener.
    rerender(
      <AppRoot
        actions={actions}
        availability={{ openTerminalDock: () => true }}
      />,
    );
    const open = keydown({ key: "j", ctrlKey: true });
    window.dispatchEvent(open);

    expect(actions.openTerminalDock).toHaveBeenCalledTimes(1);
    expect(totalCalls(actions)).toBe(1);
    expect(open.defaultPrevented).toBe(true);
  });

  it("leaves Escape unhandled while nothing is streaming", () => {
    const actions = createActions();
    render(
      <AppRoot
        actions={actions}
        availability={{ stopStreaming: () => false }}
      />,
    );

    // FR-012/FR-003: an idle Escape is not a match at all, so it must not be
    // cancelled — closing a popover or an IME candidate window keeps working.
    const idle = keydown({ key: "Escape" });
    window.dispatchEvent(idle);

    expect(actions.stopStreaming).not.toHaveBeenCalled();
    expect(totalCalls(actions)).toBe(0);
    expect(idle.defaultPrevented).toBe(false);
  });

  it("stops a streaming turn exactly once for Escape", () => {
    const actions = createActions();
    render(
      <AppRoot
        actions={actions}
        availability={{ stopStreaming: () => true }}
      />,
    );

    const streaming = keydown({ key: "Escape" });
    window.dispatchEvent(streaming);

    expect(actions.stopStreaming).toHaveBeenCalledTimes(1);
    expect(totalCalls(actions)).toBe(1);
    expect(streaming.defaultPrevented).toBe(true);
  });

  it("gives Escape to an open dialog instead of stopping the turn", () => {
    const actions = createActions();
    const onEscape = vi.fn();
    render(
      <AppRoot
        actions={actions}
        availability={{ stopStreaming: () => true }}
      >
        <DialogLayer onEscape={onEscape} />
      </AppRoot>,
    );

    // FR-003/R20: the topmost layer owns Escape; the global stop row must not also
    // fire, so one press never closes a dialog and kills the turn at once.
    const event = keydown({ key: "Escape" });
    window.dispatchEvent(event);

    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(actions.stopStreaming).not.toHaveBeenCalled();
    expect(totalCalls(actions)).toBe(0);
    expect(event.defaultPrevented).toBe(true);
  });

  it("dispatches nothing for registry ids whose action lands in a later task", () => {
    const actions = createActions();
    render(<AppRoot actions={actions} />);

    // R22/R25: chat.find stays metadata-only at the app level; it is wired by
    // ChatPane's chat scope (T008), so the app-level provider must not fire it.
    const combos: KeyboardEventInit[] = [
      { key: "f", ctrlKey: true },
    ];
    const events = combos.map((init) => keydown(init));
    for (const event of events) window.dispatchEvent(event);

    expect(totalCalls(actions)).toBe(0);
    expect(events.map((event) => event.defaultPrevented)).toEqual(
      combos.map(() => false),
    );
  });

  it("dispatches the four T020 actions from the app-level provider", () => {
    const actions = createActions();
    render(<AppRoot actions={actions} />);

    // T020: session.prev, session.next, dock.files and session.rename are now wired.
    const combos: Array<{ init: KeyboardEventInit; action: keyof Actions }> = [
      { init: { key: "ArrowUp", altKey: true }, action: "prevSession" },
      { init: { key: "ArrowDown", altKey: true }, action: "nextSession" },
      { init: { key: "e", ctrlKey: true, shiftKey: true }, action: "toggleFilesDock" },
      { init: { key: "F2" }, action: "renameSession" },
    ];

    for (const { init } of combos) {
      window.dispatchEvent(keydown(init));
    }

    for (const { action } of combos) {
      expect(actions[action]).toHaveBeenCalledTimes(1);
    }
    expect(totalCalls(actions)).toBe(4);
  });
});
