import { describe, expect, it } from "vitest";
import type { TranscriptItem } from "./acp/transcript";
import { estimateMessages } from "./messageEstimates";

const translate = (key: string) => key;

function user(text: string): TranscriptItem {
  return { kind: "user", id: "u", text } as TranscriptItem;
}

function assistant(text: string): TranscriptItem {
  return { kind: "assistant", id: "a", text } as TranscriptItem;
}

describe("estimateMessages", () => {
  it("estimates tokens from character counts and numbers labels", () => {
    const estimates = estimateMessages(
      [user("abcd"), assistant("x".repeat(400))],
      translate,
    );

    expect(estimates).toEqual([
      { label: "1. 用户消息", tokens: 1 },
      { label: "2. 助手消息", tokens: 100 },
    ]);
  });

  it("skips empty items and keeps the newest entries", () => {
    const items = [
      user(""),
      ...Array.from({ length: 60 }, (_, index) => user(`m${index}`)),
    ];

    const estimates = estimateMessages(items, translate);

    expect(estimates).toHaveLength(50);
    expect(estimates[0].label).toBe("11. 用户消息");
    expect(estimates[49].label).toBe("60. 用户消息");
  });
});
