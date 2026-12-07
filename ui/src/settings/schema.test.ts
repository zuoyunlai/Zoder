import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSettingsStore,
  type SettingDefinition,
  type SettingsStoreOptions,
} from "./schema";

interface TestSettings {
  width: number;
  mode: string;
}

const definitions: {
  [K in keyof TestSettings]: SettingDefinition<TestSettings[K]>;
} = {
  width: {
    defaultValue: 900,
    parse: (value) =>
      typeof value === "number" && value > 0 ? value : undefined,
  },
  mode: {
    defaultValue: "auto",
    parse: (value) =>
      value === "auto" || value === "manual" ? value : undefined,
  },
};

function makeStore(
  overrides: Partial<SettingsStoreOptions<TestSettings>> = {},
) {
  return createSettingsStore<TestSettings>({
    key: "test.settings",
    version: 1,
    definitions,
    ...overrides,
  });
}

describe("createSettingsStore", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("falls back to defaults for missing or corrupt storage", () => {
    expect(makeStore().get()).toEqual({ width: 900, mode: "auto" });

    localStorage.setItem("test.settings", "{not json");
    expect(makeStore().get()).toEqual({ width: 900, mode: "auto" });
  });

  it("validates fields and drops unknown values", () => {
    localStorage.setItem(
      "test.settings",
      JSON.stringify({
        version: 1,
        values: { width: -4, mode: "manual", extra: "ignored" },
      }),
    );

    expect(makeStore().get()).toEqual({ width: 900, mode: "manual" });
  });

  it("migrates an older envelope and persists the new version", () => {
    localStorage.setItem(
      "test.settings",
      JSON.stringify({ version: 1, values: { width: 720, mode: "manual" } }),
    );

    const store = makeStore({
      version: 2,
      migrate: (values, fromVersion) =>
        fromVersion < 2 && typeof values.width === "number"
          ? { width: values.width * 2 }
          : undefined,
    });

    expect(store.get()).toEqual({ width: 1440, mode: "manual" });
    expect(JSON.parse(localStorage.getItem("test.settings") ?? "{}")).toMatchObject(
      { version: 2, values: { width: 1440, mode: "manual" } },
    );
  });

  it("seeds from legacy values once", () => {
    const legacy = vi.fn(() => ({ width: 1080 }));
    const store = makeStore({ legacy });

    expect(store.get().width).toBe(1080);
    expect(legacy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem("test.settings") ?? "{}")).toMatchObject(
      { version: 1, values: { width: 1080, mode: "auto" } },
    );
  });

  it("notifies subscribers when a value changes", () => {
    const store = makeStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.set({ width: 720 });

    expect(store.get().width).toBe(720);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem("test.settings") ?? "{}")).toMatchObject(
      { version: 1, values: { width: 720, mode: "auto" } },
    );
  });
});
