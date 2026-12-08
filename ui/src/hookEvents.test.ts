import { describe, expect, it } from "vitest";
import {
  HOOK_EVENTS,
  hookEventApplicable,
  hookEventCounts,
  hookEventFired,
  hookEventKnown,
} from "./hookEvents";

describe("hookEvents", () => {
  it("knows Claude Code events and marks which ones Zoder fires", () => {
    expect(hookEventKnown("PreToolUse")).toBe(true);
    expect(hookEventFired("PreToolUse")).toBe(true);
    expect(hookEventKnown("PermissionRequest")).toBe(true);
    expect(hookEventFired("PermissionRequest")).toBe(true);
    expect(hookEventKnown("Setup")).toBe(true);
    expect(hookEventFired("Setup")).toBe(true);
    expect(hookEventKnown("DirectoryAdded")).toBe(true);
    expect(hookEventFired("DirectoryAdded")).toBe(false);
    expect(hookEventApplicable("DirectoryAdded")).toBe(false);
    expect(hookEventKnown("NotARealEvent")).toBe(false);
  });

  it("keeps the event table free of duplicates", () => {
    const names = HOOK_EVENTS.map((event) => event.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("counts fired and total events", () => {
    const counts = hookEventCounts();
    expect(counts.total).toBe(HOOK_EVENTS.length);
    expect(counts.fired).toBeGreaterThan(0);
    expect(counts.fired).toBeLessThan(counts.total);
  });
});
