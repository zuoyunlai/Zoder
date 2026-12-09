import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillEntry } from "./skills";
import {
  buildSkillsLock,
  compareSkillsLock,
  parseSkillsLock,
  recordSkillLock,
  recordSkillLocks,
  removeSkillLock,
  skillHash,
  skillNameConflict,
  SKILLS_LOCK_PATH,
} from "./skillsLock";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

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
  beforeEach(() => {
    invokeMock.mockReset();
    isTauriMock.mockReset();
    isTauriMock.mockReturnValue(false);
  });

  it("hashes skill content deterministically", async () => {
    const first = await skillHash(skill("review", "check the diff"));
    const second = await skillHash(skill("review", "check the diff"));
    const changed = await skillHash(skill("review", "check the diff twice"));

    expect(first).toBe(second);
    expect(changed).not.toBe(first);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
  });

  it("hashes frontmatter properties and ignores surrounding whitespace", async () => {
    const base = {
      ...skill("review", "check the diff"),
      properties: { "allowed-tools": ["read"], model: "sonnet" },
    };
    const changed = {
      ...base,
      properties: { "allowed-tools": ["write"], model: "sonnet" },
    };

    expect(await skillHash(base)).not.toBe(await skillHash(changed));
    expect(await skillHash(skill("review", "\n\ncheck the diff\n"))).toBe(
      await skillHash(skill("review", "check the diff")),
    );
  });

  it("includes supporting file contents in the hash", async () => {
    isTauriMock.mockReturnValue(true);
    invokeMock
      .mockResolvedValueOnce([{ relative: "guide.md", hash: "a".repeat(64) }])
      .mockResolvedValueOnce([{ relative: "guide.md", hash: "b".repeat(64) }]);

    const first = await skillHash(skill("review", "check the diff"));
    const second = await skillHash(skill("review", "check the diff"));

    expect(first).not.toBe(second);
    expect(invokeMock).toHaveBeenCalledWith("skill_supporting_digests", {
      skillDir: "C:\\skills\\review",
    });
  });

  it("captures only project skills", async () => {    const lock = await buildSkillsLock([
      skill("review", "global", true),
      skill("conventions", "project"),
    ]);

    expect(Object.keys(lock.skills)).toEqual(["conventions"]);
    expect(lock.version).toBe(1);
  });

  it("preserves source and version when rebuilding a lock", async () => {
    const lock = await buildSkillsLock(
      [skill("conventions", "project")],
      {
        version: 1,
        skills: {
          conventions: {
            hash: "old",
            version: "1.0.0",
            source: "git+https://example/skills",
          },
        },
      },
    );

    expect(lock.skills.conventions).toMatchObject({
      version: "1.0.0",
      source: "git+https://example/skills",
    });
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

  it("records project skills into a new lock", async () => {
    invokeMock.mockRejectedValueOnce(new Error("missing"));

    await recordSkillLocks(
      "G:/work",
      [skill("conventions", "project"), skill("review", "global", true)],
      "import",
    );

    const write = invokeMock.mock.calls.find(
      ([command]) => command === "write_workspace_file",
    );
    expect(write?.[1]).toMatchObject({
      workspace: "G:/work",
      relative: SKILLS_LOCK_PATH,
    });
    const lock = JSON.parse(write?.[1].content as string);
    expect(Object.keys(lock.skills)).toEqual(["conventions"]);
    expect(lock.skills.conventions.source).toBe("import");
  });

  it("records a single skill without dropping existing entries", async () => {
    invokeMock.mockResolvedValueOnce(
      JSON.stringify({
        version: 1,
        skills: { existing: { hash: "abc" } },
      }),
    );

    await recordSkillLock("G:/work", skill("conventions", "project"), "edit");

    const write = invokeMock.mock.calls.find(
      ([command]) => command === "write_workspace_file",
    );
    const lock = JSON.parse(write?.[1].content as string);
    expect(Object.keys(lock.skills).sort()).toEqual(["conventions", "existing"]);
    expect(lock.skills.existing.hash).toBe("abc");
  });

  it("preserves source and version when re-recording a skill", async () => {
    invokeMock.mockResolvedValueOnce(
      JSON.stringify({
        version: 1,
        skills: {
          conventions: {
            hash: "old",
            version: "1.0.0",
            source: "git+https://example/skills",
          },
        },
      }),
    );

    await recordSkillLock("G:/work", skill("conventions", "updated"));

    const write = invokeMock.mock.calls.find(
      ([command]) => command === "write_workspace_file",
    );
    const lock = JSON.parse(write?.[1].content as string);
    expect(lock.skills.conventions).toMatchObject({
      version: "1.0.0",
      source: "git+https://example/skills",
    });
    expect(lock.skills.conventions.hash).not.toBe("old");
  });

  it("removes a skill from the lock", async () => {
    invokeMock.mockResolvedValueOnce(
      JSON.stringify({
        version: 1,
        skills: { remove: { hash: "abc" }, keep: { hash: "def" } },
      }),
    );

    await removeSkillLock("G:/work", "remove");

    const write = invokeMock.mock.calls.find(
      ([command]) => command === "write_workspace_file",
    );
    const lock = JSON.parse(write?.[1].content as string);
    expect(lock.skills).toEqual({ keep: { hash: "def" } });
  });

  it("does nothing when removing from a missing lock", async () => {
    invokeMock.mockRejectedValueOnce(new Error("missing"));

    await removeSkillLock("G:/work", "missing");

    expect(
      invokeMock.mock.calls.some(
        ([command]) => command === "write_workspace_file",
      ),
    ).toBe(false);
  });
});
