import { describe, expect, it } from "vitest";
import type { TranscriptItem } from "./acp/transcript";
import { automaticHandoffAllowed, buildHandoffSeed } from "./handoffSeed";

const items: TranscriptItem[] = [
  { kind: "user", id: "u1", text: "Please refactor the parser", attachments: [{ name: "a.png", kind: "image", mimeType: "image/png", dataUrl: "data:image/png;base64,SECRET" }] },
  { kind: "thought", id: "t1", text: "internal reasoning should not leak" },
  { kind: "assistant", id: "a1", text: "Sure, I will inspect it." },
  { kind: "tool", id: "tool1", title: "Read", toolCallId: "c1", status: "completed", output: "TOOL OUTPUT" },
  { kind: "assistant", id: "a2", text: "Done. The parser now streams." },
  { kind: "error", id: "e1", text: "transient error" },
];

describe("handoffSeed", () => {
  it("keeps only user/assistant text and strips reasoning, tools and attachments", () => {
    const seed = buildHandoffSeed(items, { sourceThreadId: "th-1", sourceTitle: "Parser refactor" });
    expect(seed.lossy).toBe(true);
    expect(seed.text).toContain("[user] Please refactor the parser");
    expect(seed.text).toContain("[assistant] Sure, I will inspect it.");
    expect(seed.text).toContain("[assistant] Done. The parser now streams.");
    expect(seed.text).toContain("Parser refactor");
    expect(seed.text).not.toContain("internal reasoning");
    expect(seed.text).not.toContain("TOOL OUTPUT");
    expect(seed.text).not.toContain("base64");
    expect(seed.text).not.toContain("transient error");
    expect(seed.omittedAttachments).toBe(1);
    expect(seed.includedMessages).toBe(3);
    expect(seed.droppedMessages).toBe(0);
  });

  it("trims oldest messages first and respects the budget", () => {
    const seed = buildHandoffSeed(items, { budgetChars: 80, sourceThreadId: "th-1" });
    expect(seed.text.length).toBeLessThanOrEqual(80);
    expect(seed.truncated).toBe(true);
    expect(seed.includedMessages).toBeLessThan(3);
    expect(seed.text).toContain("Done. The parser");
  });

  it("never auto-triggers on error, quota, disconnect or timeout", () => {
    expect(automaticHandoffAllowed("user")).toBe(true);
    expect(automaticHandoffAllowed("manual")).toBe(false);
    expect(automaticHandoffAllowed("error")).toBe(false);
    expect(automaticHandoffAllowed("quota")).toBe(false);
    expect(automaticHandoffAllowed("disconnect")).toBe(false);
    expect(automaticHandoffAllowed("timeout")).toBe(false);
  });
});
