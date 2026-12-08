import type { SkillEntry } from "./skills";

export type SkillLayer = "project" | "plugin" | "global" | "builtin";

const PLUGIN_SEGMENTS = [
  "/.agents/plugins/",
  "/.goose/plugins/",
  "/.claude/plugins/",
];

export function skillLayer(entry: SkillEntry): SkillLayer {
  if (entry.type === "builtinSkill" || entry.path.startsWith("builtin://")) {
    return "builtin";
  }
  const path = entry.path.replace(/\\/g, "/").toLowerCase();
  if (PLUGIN_SEGMENTS.some((segment) => path.includes(segment))) {
    return "plugin";
  }
  return entry.global ? "global" : "project";
}

export function skillLayerKey(layer: SkillLayer): string {
  switch (layer) {
    case "project":
      return "工作区";
    case "plugin":
      return "插件";
    case "global":
      return "全局";
    case "builtin":
      return "内置";
  }
}
