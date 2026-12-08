import { describe, expect, it } from "vitest";
import {
  filterUserInvocableCommands,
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
    expect(skillFieldSupport("allowed-tools")).toBe("stored");
    expect(skillFieldSupport("model")).toBe("stored");
    expect(skillFieldSupport("context")).toBe("stored");
    expect(skillFieldSupport("unknown")).toBe("ignored");
  });
});
