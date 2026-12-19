import { describe, expect, it } from "vitest";
import { isThreadId, threadIdForSession } from "./threadBinding";

describe("threadBinding (P0 T007/T008)", () => {
  it("derives a stable, valid thread id from backend and session", () => {
    const first = threadIdForSession("claude-code", "sess-1");
    expect(first).toBe(threadIdForSession("claude-code", "sess-1"));
    expect(isThreadId(first)).toBe(true);
    expect(first.length).toBeLessThanOrEqual(64);
  });

  it("keeps the same session id distinct across backends", () => {
    const a = threadIdForSession("bundled", "sess-1");
    const b = threadIdForSession("claude-code", "sess-1");
    expect(a).not.toBe(b);
    expect(threadIdForSession("bundled", "sess-2")).not.toBe(a);
  });

  it("accepts only ids the Rust thread_store validator accepts", () => {
    expect(isThreadId("good.id_1-a")).toBe(true);
    expect(isThreadId("bad id")).toBe(false);
    expect(isThreadId("")).toBe(false);
    expect(isThreadId("a".repeat(65))).toBe(false);
  });
});
