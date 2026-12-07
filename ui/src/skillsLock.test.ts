import { describe, expect, it } from "vitest";
import type { SkillEntry } from "./skills";
import {
  buildSkillsLock,
  compareSkillsLock,
  parseSkillsLock,
  skillHash,
  skillNameConflict,
} from "./skillsLock";

function skill(
  name: string,
  content: string,
  global = false,
): SkillEntry {
  return {
    type: "skill",
    name,
    description: `${name} description`,
    content,
    path: `C:\\skills\\${name}`,
    global,
    writable: true,
  };
}

describe("skill locks", () => {
  it("hashes skill content deterministically", async () => {
    const first = await skillHash(skill("review", "check the diff"));
    const second = await skillHash(skill("review", "check the diff"));
    const changed = await skillHash(skill("review", "check the diff twice"));

    expect(first).toBe(second);
    expect(changed).not.toBe(first);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
  });

  it("captures only project skills", async () => {
    const lock = await buildSkillsLock([
      skill("review", "global", true),
      skill("conventions", "project"),
    ]);

    expect(Object.keys(lock.skills)).toEqual(["conventions"]);
    expect(lock.version).toBe(1);
  });

  it("records optional frontmatter version and source", async () => {
    const withMeta = {
      ...skill("conventions", "project"),
      properties: { version: "1.2.0", source: "git+https://example/skills" },
    };

    const lock = await buildSkillsLock([withMeta]);

    expect(lock.skills.conventions).toMatchObject({
      version: "1.2.0",
      source: "git+https://example/skills",
    });
  });

  it("validates stored locks", () => {
    expect(
      parseSkillsLock(
        JSON.stringify({
          version: 1,
          skills: { conventions: { hash: "abc" } },
        }),
      ),
    ).toEqual({ version: 1, skills: { conventions: { hash: "abc" } } });

    expect(parseSkillsLock("not json")).toBeNull();
    expect(parseSkillsLock(JSON.stringify({ version: 2, skills: {} }))).toBeNull();
    expect(
      parseSkillsLock(JSON.stringify({ version: 1, skills: { a: {} } })),
    ).toBeNull();
  });

  it("reports locked, changed, untracked and missing skills", async () => {
    const lockedSkill = skill("locked", "same");
    const changedSkill = skill("changed", "new content");
    const untracked = skill("untracked", "fresh");
    const lock = {
      version: 1 as const,
      skills: {
        locked: { hash: await skillHash(lockedSkill) },
        changed: { hash: await skillHash(skill("changed", "old content")) },
        missing: { hash: "gone" },
      },
    };

    const statuses = await compareSkillsLock(
      [lockedSkill, changedSkill, untracked],
      lock,
    );

    expect(
      Object.fromEntries(statuses.map((status) => [status.name, status.state])),
    ).toEqual({
      locked: "locked",
      changed: "changed",
      untracked: "untracked",
      missing: "missing",
    });
  });

  it("finds a same-name skill in the other scope", () => {
    const entries = [skill("review", "global", true)];

    expect(skillNameConflict(entries, "review", false)?.name).toBe("review");
    expect(skillNameConflict(entries, "review", true)).toBeUndefined();
    expect(
      skillNameConflict(entries, "other", false),
    ).toBeUndefined();
  });
});
