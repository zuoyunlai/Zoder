import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LibrarySettings } from "./LibrarySettings";

vi.mock("../../library", () => ({
  listLibrarySkills: vi.fn(async () => ["demo"]),
  planLibrarySkill: vi.fn(async () => ({
    skill: "demo",
    canonicalHash: "abc",
    digest: "d1",
    entries: [
      { target: ".claude/skills", relativeFile: "demo/SKILL.md", action: "will-update" },
      {
        target: ".agents/skills",
        relativeFile: "demo/SKILL.md",
        action: "left-alone",
        reason: "用户修改过该副本或该文件不是 Zoder 写入的",
      },
    ],
  })),
  applyLibraryPlan: vi.fn(),
  removeLibrarySkill: vi.fn(),
  listLibraryBindings: vi.fn(async () => []),
  setLibraryBinding: vi.fn(async () => []),
}));

afterEach(cleanup);

describe("LibrarySettings (P2 T034)", () => {
  it("shows the skill matrix with conflict, native switch and unsupported rows", async () => {
    render(<LibrarySettings workspace="G:/demo" />);
    expect(await screen.findByText("技能投影矩阵")).toBeInTheDocument();
    expect((await screen.findAllByText("demo")).length).toBeGreaterThan(0);
    expect(screen.getByText("将更新")).toBeInTheDocument();
    expect(screen.getByText("Left alone（冲突/保持原样）")).toBeInTheDocument();
    expect(screen.getByText("原生开关优先")).toBeInTheDocument();
    expect(screen.getByText("无原生开关，按目录生效")).toBeInTheDocument();
    expect(screen.getByText("其他后端（未核实目录）")).toBeInTheDocument();
    expect(screen.getByText("不支持")).toBeInTheDocument();
    expect(screen.getByText("共享技能库投影")).toBeInTheDocument();
  });
});
