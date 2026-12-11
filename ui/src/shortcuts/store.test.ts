import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BindingOverrides, ShortcutBinding } from "./types";

const STORAGE_KEY = "zoder.keybindings";

const NEW_SESSION: ShortcutBinding = { key: "n", ctrl: true };
const PALETTE: ShortcutBinding = { key: "k", ctrl: true };
const CLOSE_TAB: ShortcutBinding = { key: "w", ctrl: true, shift: true };

type StoreModule = typeof import("./store");

/** The store reads storage at import time, so a fresh module instance is a fresh app start. */
async function loadStore(): Promise<StoreModule> {
  vi.resetModules();
  return import("./store");
}

function writeRaw(raw: string): void {
  localStorage.setItem(STORAGE_KEY, raw);
}

function writeEnvelope(value: unknown): void {
  writeRaw(JSON.stringify({ version: 1, value }));
}

function readRaw(): { version?: unknown; value?: unknown } {
  const text = localStorage.getItem(STORAGE_KEY);
  expect(text, "nothing was persisted").not.toBeNull();
  return JSON.parse(text as string) as { version?: unknown; value?: unknown };
}

const CORRUPT_CONFIGS: ReadonlyArray<readonly [string, string]> = [
  ["invalid JSON", "{"],
  ["null value", JSON.stringify({ version: 1, value: null })],
  ["array overrides", JSON.stringify({ version: 1, value: { overrides: [] } })],
  [
    "string overrides",
    JSON.stringify({ version: 1, value: { overrides: "nope" } }),
  ],
  ["missing overrides", JSON.stringify({ version: 1, value: {} })],
  ["non-object value", JSON.stringify({ version: 1, value: ["n"] })],
];

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  vi.resetModules();
});

describe("keybindings store", () => {
  it("starts empty without stored config and writes nothing until a change", async () => {
    const store = await loadStore();

    expect(store.KEYBINDINGS_STORAGE_KEY).toBe("zoder.keybindings");
    expect(store.KEYBINDINGS_VERSION).toBe(1);
    expect(store.getShortcutBindings()).toEqual({});
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("keeps a new binding across a restart (AC-006)", async () => {
    const first = await loadStore();
    first.setBinding("session.new", [NEW_SESSION]);
    expect(first.getShortcutBindings()).toEqual({ "session.new": [NEW_SESSION] });

    const restarted = await loadStore();
    expect(restarted.getShortcutBindings()).toEqual({
      "session.new": [NEW_SESSION],
    });
  });

  it("keeps an explicit unbind across a restart and drops it after resetBinding", async () => {
    const first = await loadStore();
    first.setBinding("session.new", null);
    first.setBinding("chat.find", []);
    expect(first.getShortcutBindings()).toEqual({
      "session.new": null,
      "chat.find": [],
    });

    const unbound = await loadStore();
    expect(unbound.getShortcutBindings()).toEqual({
      "session.new": null,
      "chat.find": [],
    });

    unbound.resetBinding("session.new");
    expect(Object.hasOwn(unbound.getShortcutBindings(), "session.new")).toBe(false);
    expect(unbound.getShortcutBindings()).toEqual({ "chat.find": [] });

    const restarted = await loadStore();
    expect(restarted.getShortcutBindings()).toEqual({ "chat.find": [] });
  });

  it("clears every override with resetAll and stays clear across a restart", async () => {
    const store = await loadStore();
    store.setBinding("session.new", [NEW_SESSION]);
    store.setBinding("terminal.close-tab", [CLOSE_TAB]);
    store.setBinding("palette.open", null);
    expect(Object.keys(store.getShortcutBindings())).toHaveLength(3);

    store.resetAll();

    expect(store.getShortcutBindings()).toEqual({});
    expect(readRaw().value).toEqual({ overrides: {} });

    const restarted = await loadStore();
    expect(restarted.getShortcutBindings()).toEqual({});
  });

  it("drops unknown command ids on load but keeps the rest of the config", async () => {
    writeRaw(
      '{"version":1,"value":{"overrides":{"bogus":[{"key":"x"}],"session.new":[{"key":"n","ctrl":true}]},"extra":"ignored"}}',
    );

    const store = await loadStore();

    expect(store.getShortcutBindings()).toEqual({
      "session.new": [{ key: "n", ctrl: true }],
    });
    expect(Object.hasOwn(store.getShortcutBindings(), "bogus")).toBe(false);
  });

  it("ignores setBinding for an id outside the registry", async () => {
    const store = await loadStore();
    const before = store.getShortcutBindings();
    let calls = 0;
    store.subscribeShortcutBindings(() => {
      calls += 1;
    });

    store.setBinding("bogus", [NEW_SESSION]);

    expect(store.getShortcutBindings()).toBe(before);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(calls).toBe(0);

    const restarted = await loadStore();
    expect(restarted.getShortcutBindings()).toEqual({});
  });

  it("treats prototype keys as unknown ids without touching Object.prototype", async () => {
    const store = await loadStore();
    const before = store.getShortcutBindings();
    let calls = 0;
    store.subscribeShortcutBindings(() => {
      calls += 1;
    });

    for (const id of ["__proto__", "constructor", "prototype"]) {
      expect(() => store.setBinding(id, [NEW_SESSION])).not.toThrow();
      expect(() => store.setBinding(id, null)).not.toThrow();
    }

    expect(store.getShortcutBindings()).toBe(before);
    expect(Object.hasOwn(store.getShortcutBindings(), "__proto__")).toBe(false);
    expect(Object.getPrototypeOf(store.getShortcutBindings())).toBe(
      Object.prototype,
    );
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(calls).toBe(0);

    const probe: Record<string, unknown> = {};
    expect(probe.polluted).toBeUndefined();
    expect(Object.getPrototypeOf(probe)).toBe(Object.prototype);
    expect(Object.keys(Object.prototype)).toEqual([]);
  });

  it.each(CORRUPT_CONFIGS)(
    "loads %s as empty overrides without throwing",
    async (_label, raw) => {
      writeRaw(raw);

      const store = await loadStore();

      expect(store.getShortcutBindings()).toEqual({});
    },
  );

  it("keeps valid entries and drops malformed ones per command", async () => {
    writeEnvelope({
      overrides: {
        "session.new": "not-an-array",
        "chat.find": [
          { key: "" },
          { key: "   " },
          { key: "f", ctrl: "yes" },
          null,
          "f",
          ["f"],
          { key: "f", ctrl: true },
          { key: "g", alt: true, shift: false },
        ],
        "palette.open": [],
      },
    });

    const store = await loadStore();

    expect(store.getShortcutBindings()).toEqual({
      "chat.find": [
        { key: "f", ctrl: true },
        { key: "g", alt: true, shift: false },
      ],
      "palette.open": [],
    });
    expect(Object.hasOwn(store.getShortcutBindings(), "session.new")).toBe(false);
  });

  it("writes the versioned envelope on mutation", async () => {
    const store = await loadStore();
    store.setBinding("terminal.close-tab", [CLOSE_TAB]);

    const raw = readRaw();
    expect(raw.version).toBe(1);
    expect(raw.value).toEqual({
      overrides: { "terminal.close-tab": [CLOSE_TAB] },
    });
  });

  it("persists resetBinding as an absent key", async () => {
    const store = await loadStore();
    store.setBinding("session.new", [NEW_SESSION]);
    store.setBinding("palette.open", [PALETTE]);

    store.resetBinding("session.new");

    expect(readRaw()).toEqual({
      version: 1,
      value: { overrides: { "palette.open": [PALETTE] } },
    });
  });

  it("notifies subscribers once per mutation and stops after unsubscribe", async () => {
    const store = await loadStore();
    let calls = 0;
    const unsubscribe = store.subscribeShortcutBindings(() => {
      calls += 1;
    });

    store.setBinding("session.new", [NEW_SESSION]);
    expect(calls).toBe(1);
    store.setBinding("session.new", null);
    expect(calls).toBe(2);
    store.resetBinding("session.new");
    expect(calls).toBe(3);

    unsubscribe();
    store.setBinding("palette.open", [PALETTE]);
    store.resetAll();
    expect(calls).toBe(3);
  });

  it("does not notify when a reset changes nothing", async () => {
    const store = await loadStore();
    let calls = 0;
    store.subscribeShortcutBindings(() => {
      calls += 1;
    });

    store.resetBinding("session.new");
    store.resetAll();

    expect(calls).toBe(0);
  });

  it("keeps the snapshot reference stable until a change and freezes it", async () => {
    const store = await loadStore();
    const empty = store.getShortcutBindings();
    expect(store.getShortcutBindings()).toBe(empty);

    store.setBinding("session.new", [NEW_SESSION]);
    const changed = store.getShortcutBindings();
    expect(changed).not.toBe(empty);
    expect(store.getShortcutBindings()).toBe(changed);

    expect(() => {
      (changed as Record<string, unknown>).injected = [];
    }).toThrow(TypeError);
    expect(() => {
      (changed["session.new"] as ShortcutBinding[]).push({ key: "x" });
    }).toThrow(TypeError);
    expect(store.getShortcutBindings()).toBe(changed);
  });

  it("copies incoming bindings so caller mutations cannot reach the snapshot", async () => {
    const store = await loadStore();
    const bindings: ShortcutBinding[] = [{ key: "n", ctrl: true }];

    store.setBinding("session.new", bindings);
    bindings[0].key = "m";
    bindings.push({ key: "z" });

    expect(store.getShortcutBindings()["session.new"]).toEqual([
      { key: "n", ctrl: true },
    ]);
  });

  it("commits a full override map and drops unknown ids", async () => {
    const store = await loadStore();
    let calls = 0;
    store.subscribeShortcutBindings(() => {
      calls += 1;
    });

    const next: BindingOverrides = {
      "session.new": [{ key: "b", ctrl: true }],
      "sidebar.toggle": null,
      "chat.find": [],
      bogus: [{ key: "x" }],
    };
    store.applyOverrides(next);

    expect(store.getShortcutBindings()).toEqual({
      "session.new": [{ key: "b", ctrl: true }],
      "sidebar.toggle": null,
      "chat.find": [],
    });
    expect(Object.hasOwn(store.getShortcutBindings(), "bogus")).toBe(false);
    expect(calls).toBe(1);

    const restarted = await loadStore();
    expect(restarted.getShortcutBindings()).toEqual({
      "session.new": [{ key: "b", ctrl: true }],
      "sidebar.toggle": null,
      "chat.find": [],
    });
  });

  it("copies the map passed to applyOverrides so later edits cannot reach the snapshot", async () => {
    const store = await loadStore();
    const bindings: ShortcutBinding[] = [{ key: "q", ctrl: true }];
    store.applyOverrides({ "session.new": bindings });

    bindings[0].key = "z";
    bindings.push({ key: "y" });

    expect(store.getShortcutBindings()["session.new"]).toEqual([
      { key: "q", ctrl: true },
    ]);
    expect(() => {
      (store.getShortcutBindings()["session.new"] as ShortcutBinding[]).push({
        key: "w",
      });
    }).toThrow(TypeError);
  });

  it("re-renders the hook on store changes and goes quiet after unmount", async () => {
    const store = await loadStore();
    const consoleError = vi.spyOn(console, "error");
    let renders = 0;

    const { result, unmount } = renderHook(() => {
      renders += 1;
      return store.useShortcutBindings();
    });

    const initial = result.current;
    expect(initial).toEqual({});
    expect(initial).toBe(store.getShortcutBindings());
    expect(renders).toBe(1);

    act(() => {
      store.setBinding("session.new", [NEW_SESSION]);
    });

    expect(renders).toBe(2);
    expect(result.current).not.toBe(initial);
    expect(result.current).toEqual({ "session.new": [NEW_SESSION] });
    expect(result.current).toBe(store.getShortcutBindings());

    unmount();
    act(() => {
      store.setBinding("palette.open", [PALETTE]);
    });

    expect(renders).toBe(2);
    expect(result.current).toEqual({ "session.new": [NEW_SESSION] });

    // The store still notifies live subscribers after the hook unmounted.
    let calls = 0;
    const unsubscribe = store.subscribeShortcutBindings(() => {
      calls += 1;
    });
    act(() => {
      store.resetAll();
    });
    expect(calls).toBe(1);
    unsubscribe();

    expect(consoleError).not.toHaveBeenCalled();
  });
});
