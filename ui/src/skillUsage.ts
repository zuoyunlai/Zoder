import type { TranscriptItem } from "./acp/transcript";

const SKILL_TOOL_NAMES = new Set(["load_skill", "skill"]);

export function skillNameFromTitle(title: string): string | null {
  const separator = title.indexOf("·");
  if (separator === -1) return null;
  const name = title.slice(separator + 1).trim();
  return name ? name : null;
}

export function skillUsage(
  items: TranscriptItem[] | null | undefined,
): Map<string, number> {
  const counts = new Map<string, number>();
  if (!items) return counts;
  for (const item of items) {
    if (item.kind !== "tool") continue;
    const tool = (item.toolName ?? "").toLowerCase();
    const title = item.title ?? "";
    const isSkillTool =
      SKILL_TOOL_NAMES.has(tool) || /^load\s+skill\b/i.test(title);
    if (!isSkillTool) continue;
    const name = skillNameFromTitle(title);
    if (!name) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}
