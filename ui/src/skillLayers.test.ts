import { describe, expect, it } from "vitest";
import { skillLayer, skillLayerKey } from "./skillLayers";
import type { SkillEntry } from "./skills";

function skill(path: string, global = false, type = "skill"): SkillEntry {
  return {
    type,
    name: "demo",
    description: "demo",
    content: "demo",
    path,
    global,
    writable: true,
  };
}

describe("skill layers", () => {
  it("classifies project, global, plugin and builtin skills", () => {
    expect(skillLayer(skill("G:\\work\\.agents\\skills\\demo"))).toBe(
      "project",
    );
    expect(
      skillLayer(skill("C:\\Users\\me\\.agents\\skills\\demo", true)),
    ).toBe("global");
    expect(
      skillLayer(
        skill("C:\\Users\\me\\.agents\\plugins\\pack\\skills\\demo", true),
      ),
    ).toBe("plugin");
    expect(skillLayer(skill("builtin://skills/demo", true, "builtinSkill"))).toBe(
      "builtin",
    );
  });

  it("normalizes separators and case", () => {
    expect(skillLayer(skill("G:/work/.agents/skills/demo"))).toBe("project");
    expect(skillLayer(skill("g:\\WORK\\.AGENTS\\SKILLS\\demo"))).toBe(
      "project",
    );
    expect(
      skillLayer(skill("C:/Users/me/.agents/plugins/pack/skills/demo", true)),
    ).toBe("plugin");
  });

  it("maps layers to i18n keys", () => {
    expect(["project", "plugin", "global", "builtin"].map((layer) =>
      skillLayerKey(layer as "project" | "plugin" | "global" | "builtin"),
    )).toEqual(["工作区", "插件", "全局", "内置"]);
  });
});
