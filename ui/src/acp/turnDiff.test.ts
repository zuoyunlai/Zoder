import { describe, expect, it } from "vitest";
import type { TranscriptItem } from "./transcript";
import { turnDiffs } from "./turnDiff";

function tool(
  id: string,
  path: string,
  oldText: string | undefined,
  newText: string,
): TranscriptItem {
  return {
    kind: "tool",
    id,
    toolCallId: id,
    title: "edit",
    status: "completed",
    diffs: [{ path, oldText, newText }],
  };
}

describe("turnDiffs", () => {
  it("returns nothing without tool diffs", () => {
    expect(turnDiffs([{ kind: "user", id: "u", text: "hi" }])).toEqual([]);
  });

  it("does not treat replayed history as the current turn", () => {
    expect(turnDiffs([tool("t1", "src/a.ts", "a", "b")])).toEqual([]);
  });

  it("merges diffs of the same file within a turn", () => {
    const items: TranscriptItem[] = [
      { kind: "user", id: "u", text: "改两处" },
      tool("t1", "src/a.ts", "one", "two"),
      tool("t2", "src/a.ts", "two", "three"),
      tool("t3", "src/b.ts", undefined, "new"),
    ];

    expect(turnDiffs(items)).toEqual([
      { path: "src/a.ts", oldText: "one", newText: "three" },
      { path: "src/b.ts", oldText: undefined, newText: "new" },
    ]);
  });

  it("ignores diffs from earlier turns", () => {
    const items: TranscriptItem[] = [
      { kind: "user", id: "u1", text: "第一轮" },
      tool("t1", "src/old.ts", "a", "b"),
      { kind: "user", id: "u2", text: "第二轮" },
      tool("t2", "src/new.ts", "c", "d"),
    ];

    expect(turnDiffs(items)).toEqual([
      { path: "src/new.ts", oldText: "c", newText: "d" },
    ]);
  });
});
