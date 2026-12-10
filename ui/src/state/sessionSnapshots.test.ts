import { describe, expect, it } from "vitest";
import type { TranscriptItem } from "../acp/transcript";
import {
  MAX_SNAPSHOTS,
  saveSnapshot,
  takeSnapshot,
  type SessionSnapshot,
} from "./sessionSnapshots";

function itemsFor(index: number): TranscriptItem[] {
  return [
    { kind: "user", id: `u${index}`, text: `问题 ${index}` },
    { kind: "assistant", id: `a${index}`, text: `回答 ${index}` },
  ];
}

function snapshot(index: number): SessionSnapshot {
  return {
    items: itemsFor(index),
    status: "ready",
    usage: { used: index, size: 100 },
    notice: null,
    suggestion: null,
    permission: null,
  };
}

describe("session snapshots", () => {
  it("keeps the newest eight snapshots", () => {
    const map = new Map<string, SessionSnapshot>();
    for (let index = 0; index < 10; index += 1) {
      saveSnapshot(map, `s${index}`, snapshot(index));
    }

    expect(MAX_SNAPSHOTS).toBe(8);
    expect(map.size).toBe(8);
    expect(map.has("s0")).toBe(false);
    expect(map.has("s1")).toBe(false);
    expect(map.has("s9")).toBe(true);
  });

  it("refreshes recency when a snapshot is saved again", () => {
    const map = new Map<string, SessionSnapshot>();
    for (let index = 0; index < MAX_SNAPSHOTS; index += 1) {
      saveSnapshot(map, `s${index}`, snapshot(index));
    }

    saveSnapshot(map, "s0", snapshot(0));
    saveSnapshot(map, "new", snapshot(99));

    expect(map.size).toBe(MAX_SNAPSHOTS);
    expect(map.has("s0")).toBe(true);
    expect(map.has("s1")).toBe(false);
    expect(map.has("new")).toBe(true);
  });

  it("reads a snapshot without removing it", () => {
    const map = new Map<string, SessionSnapshot>();
    saveSnapshot(map, "s1", snapshot(1));

    const first = takeSnapshot(map, "s1");
    const second = takeSnapshot(map, "s1");

    expect(first).toBe(second);
    expect(first?.items).toEqual(itemsFor(1));
    expect(map.has("s1")).toBe(true);
    expect(takeSnapshot(map, "missing")).toBeUndefined();
  });

  it("keeps the stored snapshot when a later notification merges into it", () => {
    const map = new Map<string, SessionSnapshot>();
    saveSnapshot(map, "s1", snapshot(1));

    const current = takeSnapshot(map, "s1");
    expect(current).toBeDefined();
    saveSnapshot(map, "s1", {
      ...current!,
      items: [...current!.items, { kind: "assistant", id: "a2", text: "续答" }],
    });

    expect(map.size).toBe(1);
    expect(takeSnapshot(map, "s1")?.items).toHaveLength(3);
  });
});
