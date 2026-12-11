import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { ShortcutProvider } from "./ShortcutProvider";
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
 * The five registry ids the app root can already run (FR-002, R22/R25). This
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
];

function createActions() {
  return {
    openSettings: vi.fn(),
    newSession: vi.fn(),
    togglePalette: vi.fn(),
    toggleSidebar: vi.fn(),
    openTerminalDock: vi.fn(),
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
}: {
  actions: Actions;
  availability?: AppCommandAvailability;
}): ReactElement {
  const commands = useAppCommands(actions, availability);
  return (
    <ShortcutProvider commands={commands}>
      <div />
    </ShortcutProvider>
  );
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

  it("dispatches nothing for registry ids whose action lands in a later task", () => {
    const actions = createActions();
    render(<AppRoot actions={actions} />);

    // R22/R25: dock.files, session.prev/next, session.stop and session.rename
    // stay metadata-only. chat.find is wired by ChatPane's chat scope (T008),
    // so it cannot fire from the app-level provider alone.
    const combos: KeyboardEventInit[] = [
      { key: "e", ctrlKey: true, shiftKey: true },
      { key: "ArrowUp", altKey: true },
      { key: "ArrowDown", altKey: true },
      { key: "Escape" },
      { key: "F2" },
      { key: "f", ctrlKey: true },
    ];
    const events = combos.map((init) => keydown(init));
    for (const event of events) window.dispatchEvent(event);

    expect(totalCalls(actions)).toBe(0);
    expect(events.map((event) => event.defaultPrevented)).toEqual(
      combos.map(() => false),
    );
  });
});
