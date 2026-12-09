import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import { formatSessionTime, isArchived } from "./sessionArchive";

describe("sessionArchive", () => {
  it("treats a session with archivedAt as archived", () => {
    expect(
      isArchived({
        sessionId: "s1",
        cwd: "C:\\work",
        _meta: { archivedAt: "2026-12-01T00:00:00Z" },
      } as SessionInfo),
    ).toBe(true);
  });

  it("does not treat missing or empty archivedAt as archived", () => {
    expect(
      isArchived({ sessionId: "s1", cwd: "C:\\work" } as SessionInfo),
    ).toBe(false);
    expect(
      isArchived({
        sessionId: "s1",
        cwd: "C:\\work",
        _meta: { archivedAt: "" },
      } as SessionInfo),
    ).toBe(false);
  });

  it("formats a timestamp for archive rows", () => {
    expect(formatSessionTime("2026-12-03T08:30:00Z")).toMatch(/\d{2}\/\d{2}/);
  });

  it("returns an empty string for missing or invalid timestamps", () => {
    expect(formatSessionTime(null)).toBe("");
    expect(formatSessionTime("not-a-date")).toBe("");
  });
});
