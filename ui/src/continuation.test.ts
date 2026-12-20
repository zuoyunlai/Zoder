import { describe, expect, it } from "vitest";
import { buildContinuationSeed, continuationSupport } from "./continuation";

describe("continuation (T054)", () => {
  it("enables continuation only with native resume or import support", () => {
    expect(
      continuationSupport({
        backendId: "a",
        name: "A",
        kind: "chat",
        nativeResume: true,
        importable: false,
      }).enabled,
    ).toBe(true);
    expect(
      continuationSupport({
        backendId: "b",
        name: "B",
        kind: "terminal",
        nativeResume: false,
        importable: true,
      }).enabled,
    ).toBe(true);
    const unsupported = continuationSupport({
      backendId: "c",
      name: "C",
      kind: "terminal",
      nativeResume: false,
      importable: false,
    });
    expect(unsupported.enabled).toBe(false);
    expect(unsupported.reason).toContain("不支持原生续接或导入");
  });

  it("cleans and trims terminal output as a lossy continuation seed", () => {
    const seed = buildContinuationSeed({
      sourceKind: "terminal",
      sourceId: "t1",
      sourceLabel: "CLI",
      terminalRaw: "\u001b[32mhello\u001b[0m\r\nworld",
      budgetChars: 18,
    });
    expect(seed.lossy).toBe(true);
    expect(seed.text).toContain("[有损续接种子]");
    expect(seed.text).toContain("hello");
    expect(seed.text).not.toContain("\u001b[32m");
    expect(seed.text.length).toBeLessThanOrEqual(18);
    expect(seed.truncated).toBe(true);
  });

  it("maps chat items to a lossy continuation seed without reasoning or tools", () => {
    const seed = buildContinuationSeed({
      sourceKind: "chat",
      sourceId: "th1",
      sourceLabel: "Chat",
      chatItems: [
        { kind: "user", id: "u1", text: "question" },
        { kind: "thought", id: "t1", text: "hidden" },
        { kind: "assistant", id: "a1", text: "answer" },
      ],
    });
    expect(seed.text).toContain("[有损续接种子]");
    expect(seed.text).toContain("question");
    expect(seed.text).toContain("answer");
    expect(seed.text).not.toContain("hidden");
  });
});
