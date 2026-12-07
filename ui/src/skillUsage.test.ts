import { describe, expect, it } from "vitest";
import type { TranscriptItem } from "./acp/transcript";
import { skillNameFromTitle, skillUsage } from "./skillUsage";

function tool(title: string, toolName?: string): TranscriptItem {
  return {
    kind: "tool",
    id: title,
    toolCallId: title,
    title,
    status: "completed",
    toolName,
  };
}

describe("skillNameFromTitle", () => {
  it("reads the name after the separator", () => {
    expect(skillNameFromTitle("Load Skill · code-review")).toBe("code-review");
    expect(skillNameFromTitle("Load Skill")).toBeNull();
    expect(skillNameFromTitle("Load Skill · ")).toBeNull();
  });
});

describe("skillUsage", () => {
  it("counts load_skill calls by skill name", () => {
    const counts = skillUsage([
      tool("Load Skill · code-review", "load_skill"),
      tool("Load Skill · code-review", "load_skill"),
      tool("Load Skill · verify", "load_skill"),
      tool("Read file", "read_file"),
    ]);
    expect(counts.get("code-review")).toBe(2);
    expect(counts.get("verify")).toBe(1);
    expect(counts.size).toBe(2);
  });

  it("falls back to the title when toolName is missing", () => {
    const counts = skillUsage([tool("load skill · deploy")]);
    expect(counts.get("deploy")).toBe(1);
  });

  it("ignores unrelated tools", () => {
    expect(skillUsage([tool("Read file", "read_file")]).size).toBe(0);
  });
});
