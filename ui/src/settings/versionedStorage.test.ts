import { beforeEach, describe, expect, it } from "vitest";
import { createVersionedStorage } from "./schema";

function parseRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") result[key] = item;
  }
  return result;
}

function makeStorage(version = 1) {
  return createVersionedStorage({
    key: "test.versioned",
    version,
    empty: () => ({}),
    parse: parseRecord,
  });
}

describe("createVersionedStorage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("wraps a legacy value once and reads it back", () => {
    localStorage.setItem(
      "test.versioned",
      JSON.stringify({ a: "hello", b: 1 }),
    );

    const storage = makeStorage();

    expect(storage.load()).toEqual({ a: "hello" });
    expect(JSON.parse(localStorage.getItem("test.versioned") ?? "{}")).toEqual({
      version: 1,
      value: { a: "hello" },
    });
    expect(storage.load()).toEqual({ a: "hello" });
  });

  it("keeps legacy data when it is invalid", () => {
    localStorage.setItem("test.versioned", "not json");
    expect(makeStorage().load()).toEqual({});
    expect(localStorage.getItem("test.versioned")).toBe("not json");
  });

  it("migrates an older envelope", () => {
    localStorage.setItem(
      "test.versioned",
      JSON.stringify({ version: 1, value: { a: "old" } }),
    );

    const storage = createVersionedStorage({
      key: "test.versioned",
      version: 2,
      empty: () => ({}),
      parse: parseRecord,
      migrate: (value, fromVersion) =>
        fromVersion < 2 ? { a: `${(value as { a: string }).a}+new` } : value,
    });

    expect(storage.load()).toEqual({ a: "old+new" });
    expect(JSON.parse(localStorage.getItem("test.versioned") ?? "{}")).toMatchObject(
      { version: 2, value: { a: "old+new" } },
    );
  });

  it("saves and loads an envelope", () => {
    const storage = makeStorage();

    storage.save({ a: "value" });

    expect(JSON.parse(localStorage.getItem("test.versioned") ?? "{}")).toEqual({
      version: 1,
      value: { a: "value" },
    });
    expect(storage.load()).toEqual({ a: "value" });
  });
});
