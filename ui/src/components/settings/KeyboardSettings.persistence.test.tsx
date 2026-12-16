import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";

const STORAGE_KEY = "zoder.keybindings";

type StoreModule = typeof import("../../shortcuts/store");
type DefaultsModule = typeof import("../../shortcuts/defaults");
type SettingsModule = typeof import("./KeyboardSettings");

interface StartedApp {
  KeyboardSettings: SettingsModule["KeyboardSettings"];
  ShortcutProvider: typeof import("../../shortcuts/ShortcutProvider")["ShortcutProvider"];
  DEFAULT_SHORTCUT_COMMANDS: DefaultsModule["DEFAULT_SHORTCUT_COMMANDS"];
  store: StoreModule;
}

/**
 * The store and i18n read storage at import time, so a fresh module graph is a
 * fresh app start (the restart semantics AC-006/AC-016 talk about). Everything a
 * test touches comes from this one graph: mixing in the file's static imports
 * would hand the test a second store instance with its own snapshot.
 */
async function startApp(): Promise<StartedApp> {
  vi.resetModules();
  const store = await import("../../shortcuts/store");
  const { DEFAULT_SHORTCUT_COMMANDS } = await import("../../shortcuts/defaults");
  const { KeyboardSettings } = await import("./KeyboardSettings");
  const { ShortcutProvider } = await import("../../shortcuts/ShortcutProvider");
  return { KeyboardSettings, ShortcutProvider, DEFAULT_SHORTCUT_COMMANDS, store };
}

/**
 * The state shape `{ overrides }` is TECH.md §4; the `{ version, value }`
 * wrapper is written by `settings/schema.ts:128`.
 */
function writeStoredOverrides(overrides: unknown): void {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ version: 1, value: { overrides } }),
  );
}

function readStoredOverrides(): Record<string, unknown> {
  const text = localStorage.getItem(STORAGE_KEY);
  expect(text, "nothing was persisted").not.toBeNull();
  const envelope = JSON.parse(text as string) as {
    version?: unknown;
    value?: { overrides?: Record<string, unknown> };
  };
  expect(envelope.version).toBe(1);
  return envelope.value?.overrides ?? {};
}

function rowOf(commandId: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-command-id="${commandId}"]`,
  );
  expect(row, `row for ${commandId}`).not.toBeNull();
  return row as HTMLElement;
}

/**
 * Same dispatch as KeyboardSettings.test.tsx: the recording listener sits on
 * window in the capture phase, so the event must take a real bubble path from
 * <body>. Wrapped in act() because the listener lives outside React.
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

/** Clicks 录制 on a row and commits the combination through the real UI path. */
function record(commandId: string, init: KeyboardEventInit): void {
  fireEvent.click(within(rowOf(commandId)).getByRole("button", { name: "录制" }));
  // Fail at the cause if the click never entered recording mode.
  expect(
    within(rowOf(commandId)).getByRole("button", { name: "正在录制…" }),
  ).toBeInTheDocument();
  press(init);
}

const CORRUPT_CONFIGS: ReadonlyArray<readonly [string, string]> = [
  ["invalid JSON", "{"],
  ["null value", JSON.stringify({ version: 1, value: null })],
];

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetModules();
});

describe("KeyboardSettings across a restart", () => {
  it("shows a stored override and writes a new recording into the same envelope (AC-006)", async () => {
    writeStoredOverrides({ "session.new": [{ key: "q", ctrl: true }] });
    const { KeyboardSettings, ShortcutProvider, store } = await startApp();

    render(<ShortcutProvider commands={[]}><KeyboardSettings /></ShortcutProvider>);

    // Read path: the page reflects the config the previous run persisted.
    expect(store.getShortcutBindings()).toEqual({
      "session.new": [{ key: "q", ctrl: true }],
    });
    const row = rowOf("session.new");
    expect(within(row).getByText("Ctrl+Q")).toBeInTheDocument();
    expect(within(row).getByText("已修改")).toBeInTheDocument();

    // Write path, closed in the same "app start": recorder -> store -> storage.
    record("palette.open", { key: "u", ctrlKey: true });

    expect(store.getShortcutBindings()).toEqual({
      "session.new": [{ key: "q", ctrl: true }],
      "palette.open": [{ key: "u", ctrl: true }],
    });
    expect(readStoredOverrides()).toEqual({
      "session.new": [{ key: "q", ctrl: true }],
      "palette.open": [{ key: "u", ctrl: true }],
    });
    expect(within(rowOf("palette.open")).getByText("Ctrl+U")).toBeInTheDocument();
    expect(within(rowOf("palette.open")).getByText("已修改")).toBeInTheDocument();
  });

  it("ignores an unknown command id on load and again when writing back (NFR-004)", async () => {
    writeStoredOverrides({
      "session.new": [{ key: "q", ctrl: true }],
      "ghost.command": [{ key: "z" }],
    });
    const { KeyboardSettings, ShortcutProvider, DEFAULT_SHORTCUT_COMMANDS, store } = await startApp();

    render(<ShortcutProvider commands={[]}><KeyboardSettings /></ShortcutProvider>);

    // The stale id never reaches the page and never disturbs the valid override.
    // Row absence is structural (the page maps the registry); the snapshot below
    // is what actually tests load-time filtering.
    expect(
      document.querySelector('[data-command-id="ghost.command"]'),
    ).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(
      DEFAULT_SHORTCUT_COMMANDS.length,
    );
    expect(within(rowOf("session.new")).getByText("已修改")).toBeInTheDocument();
    expect(store.getShortcutBindings()).toEqual({
      "session.new": [{ key: "q", ctrl: true }],
    });

    record("chat.find", { key: "g", ctrlKey: true });

    // End-to-end stamp. It cannot fail on a write-filter regression alone (the
    // load filter already emptied the snapshot); setBinding-level write
    // filtering stays covered by store.test.ts:304.
    const written = readStoredOverrides();
    expect(written).toEqual({
      "session.new": [{ key: "q", ctrl: true }],
      "chat.find": [{ key: "g", ctrl: true }],
    });
    expect(Object.hasOwn(written, "ghost.command")).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).not.toContain("ghost.command");
    expect(within(rowOf("chat.find")).getByText("Ctrl+G")).toBeInTheDocument();
  });

  it.each(CORRUPT_CONFIGS)(
    "renders every row at its default for %s (AC-016)",
    async (_label, raw) => {
      localStorage.setItem(STORAGE_KEY, raw);
      const { KeyboardSettings, ShortcutProvider, DEFAULT_SHORTCUT_COMMANDS, store } =
        await startApp();

      expect(() =>
        render(<ShortcutProvider commands={[]}><KeyboardSettings /></ShortcutProvider>),
      ).not.toThrow();

      expect(store.getShortcutBindings()).toEqual({});
      // The first-release registry has 13 rows; a corrupt config must not lose
      // one. The literal is a deliberate staleness alarm for registry growth —
      // the length assertion below encodes the same registry fact.
      const rows = screen.getAllByRole("listitem");
      expect(rows).toHaveLength(13);
      expect(rows).toHaveLength(DEFAULT_SHORTCUT_COMMANDS.length);
      for (const command of DEFAULT_SHORTCUT_COMMANDS) {
        const row = rowOf(command.id);
        expect(within(row).getByText("默认")).toBeInTheDocument();
      }
      expect(screen.getByLabelText("搜索快捷键")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "恢复全部默认" })).toBeDisabled();
    },
  );
});
