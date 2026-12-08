import { describe, expect, it } from "vitest";
import {
  filterUserInvocableCommands,
  lintSkill,
  skillFieldSupport,
  skillMeta,
  type SkillEntry,
} from "./skills";

function entry(properties: Record<string, unknown> = {}): SkillEntry {
  return {
    type: "skill",
    name: "demo",
    description: "demo skill",
    content: "do it",
    path: "/tmp/demo/SKILL.md",
    global: false,
    writable: true,
    properties,
  };
}

describe("lintSkill", () => {
  it("accepts a skill whose description only states the trigger", () => {
    expect(
      lintSkill({
        name: "review-code",
        description: "当用户要求审查代码时使用。",
        content: "先阅读 diff，再列出问题。",
      }),
    ).toEqual([]);
  });

  it("warns when the description summarizes a workflow", () => {
    const issues = lintSkill({
      name: "review",
      description: "审查代码：第一步阅读 diff，然后列出问题。",
      content: "先阅读 diff，再列出问题。",
    });

    expect(
      issues.some((issue) => issue.message.includes("不要总结流程")),
    ).toBe(true);
  });

  it("warns on invalid names and missing trigger prefixes", () => {
    const issues = lintSkill({
      name: "审查 代码",
      description: "审查代码",
      content: "先阅读 diff。",
    });

    expect(issues.some((issue) => issue.field === "name")).toBe(true);
    expect(issues.some((issue) => issue.message.includes("开头"))).toBe(true);
  });

  it("warns on long content and concrete tool names", () => {
    const content =
      `${Array.from({ length: 301 }, () => "行").join("\n")}\n` +
      "调用 bash 和 write_file。";
    const issues = lintSkill({
      name: "demo",
      description: "当需要演示时使用。",
      content,
    });

    expect(issues.some((issue) => issue.message.includes("较长"))).toBe(true);
    expect(issues.some((issue) => issue.message.includes("工具名"))).toBe(true);
  });

  it("reports empty name and content as errors", () => {
    const issues = lintSkill({ name: "", description: "", content: "" });

    expect(
      issues.some(
        (issue) => issue.level === "error" && issue.field === "name",
      ),
    ).toBe(true);
    expect(
      issues.some(
        (issue) => issue.level === "error" && issue.field === "content",
      ),
    ).toBe(true);
  });
});

describe("skillMeta", () => {
  it("defaults to user-invocable and model-invocable", () => {
    const meta = skillMeta(entry());
    expect(meta.userInvocable).toBe(true);
    expect(meta.modelInvocable).toBe(true);
    expect(meta.argumentHint).toBeNull();
    expect(meta.allowedTools).toEqual([]);
  });

  it("reads booleans from YAML-ish values", () => {
    expect(
      skillMeta(entry({ "user-invocable": "false" })).userInvocable,
    ).toBe(false);
    expect(
      skillMeta(entry({ "disable-model-invocation": true })).modelInvocable,
    ).toBe(false);
    expect(
      skillMeta(entry({ "disable-model-invocation": "no" })).modelInvocable,
    ).toBe(true);
  });

  it("splits tool lists without breaking parenthesised arguments", () => {
    const meta = skillMeta(
      entry({
        "allowed-tools": "Read Bash(git status:*) Bash(git commit:*)",
        "disallowed-tools": ["AskUserQuestion"],
      }),
    );
    expect(meta.allowedTools).toEqual([
      "Read",
      "Bash(git status:*)",
      "Bash(git commit:*)",
    ]);
    expect(meta.disallowedTools).toEqual(["AskUserQuestion"]);
  });

  it("reads paths, model, effort, context and agent", () => {
    const meta = skillMeta(
      entry({
        paths: "ui/src/**, apps/desktop/**",
        model: "haiku",
        effort: "low",
        context: "fork",
        agent: "Explore",
        "argument-hint": "[issue-number]",
      }),
    );
    expect(meta.paths).toEqual(["ui/src/**", "apps/desktop/**"]);
    expect(meta.model).toBe("haiku");
    expect(meta.effort).toBe("low");
    expect(meta.fork).toBe(true);
    expect(meta.agent).toBe("Explore");
    expect(meta.argumentHint).toBe("[issue-number]");
  });
});

describe("filterUserInvocableCommands", () => {
  const commands = [
    { name: "skills", description: "builtin" },
    { name: "secret-skill", description: "hidden" },
    { name: "visible-skill", description: "shown" },
    { name: "plugin:hidden-plugin", description: "namespace" },
  ];

  it("hides commands for skills marked user-invocable: false", () => {
    const skills = [
      { ...entry({ "user-invocable": false }), name: "secret-skill" },
      { ...entry(), name: "visible-skill" },
      {
        ...entry({ "user-invocable": "false" }),
        name: "hidden-plugin",
      },
    ];
    const visible = filterUserInvocableCommands(commands, skills);
    expect(visible.map((command) => command.name)).toEqual([
      "skills",
      "visible-skill",
    ]);
  });

  it("keeps every command when no skill hides itself", () => {
    expect(filterUserInvocableCommands(commands, [])).toEqual(commands);
  });
});

describe("skillFieldSupport", () => {
  it("marks user-invocable as enforced and unenforced fields as stored", () => {
    expect(skillFieldSupport("user-invocable")).toBe("enforced");
    expect(skillFieldSupport("argument-hint")).toBe("enforced");
    expect(skillFieldSupport("disable-model-invocation")).toBe("enforced");
    expect(skillFieldSupport("paths")).toBe("enforced");
    expect(skillFieldSupport("allowed-tools")).toBe("enforced");
    expect(skillFieldSupport("disallowed-tools")).toBe("enforced");
    expect(skillFieldSupport("model")).toBe("enforced");
    expect(skillFieldSupport("effort")).toBe("enforced");
    expect(skillFieldSupport("context")).toBe("enforced");
    expect(skillFieldSupport("agent")).toBe("enforced");
    expect(skillFieldSupport("unknown")).toBe("ignored");
  });
});
