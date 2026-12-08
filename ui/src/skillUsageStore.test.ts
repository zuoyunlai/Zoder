import { beforeEach, describe, expect, it } from "vitest";
import type { TranscriptItem } from "./acp/transcript";
import {
  loadSkillUsage,
  recordSkillUsage,
  saveSkillUsage,
  totalFor,
} from "./skillUsageStore";

function tool(id: string, title: string): TranscriptItem {
  return {
    kind: "tool",
    id,
    toolCallId: id,
    title,
    status: "completed",
    toolName: "load_skill",
  };
}

describe("skillUsageStore", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("counts each skill hit once across repeated recordings", () => {
    const items = [
      tool("t1", "Load Skill · verify"),
      tool("t2", "Load Skill · verify"),
    ];
    const first = recordSkillUsage(items, { counts: {}, seen: [] });
    expect(first.changed).toBe(true);
    expect(totalFor(first.totals, "verify")).toBe(2);

    const second = recordSkillUsage(items, first.totals);
    expect(second.changed).toBe(false);
    expect(totalFor(second.totals, "verify")).toBe(2);
  });

  it("accumulates across sessions", () => {
    const first = recordSkillUsage([tool("a", "Load Skill · verify")], {
      counts: {},
      seen: [],
    });
    const second = recordSkillUsage(
      [tool("b", "Load Skill · verify")],
      first.totals,
    );
    expect(totalFor(second.totals, "verify")).toBe(2);
  });

  it("persists and reloads totals", () => {
    saveSkillUsage({ counts: { verify: 3 }, seen: ["x"] });
    const loaded = loadSkillUsage();
    expect(totalFor(loaded, "verify")).toBe(3);
    expect(loaded.seen).toEqual(["x"]);
  });

  it("ignores malformed storage", () => {
    window.localStorage.setItem("zoder.skillUsage.v1", "{not json");
    expect(loadSkillUsage()).toEqual({ counts: {}, seen: [] });
  });
});
