import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { storeState } = vi.hoisted(() => ({
  storeState: {
    listSkills: vi.fn(),
    createSkill: vi.fn(),
    updateSkill: vi.fn(),
    deleteSkill: vi.fn(),
    exportSkill: vi.fn(),
    importSkill: vi.fn(),
  },
}));

vi.mock("../../state/store", () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}));

import { SkillSettings } from "./SkillSettings";

const reviewSkill = {
  type: "skill",
  name: "代码审查",
  description: "审查最近改动",
  content: "按清单审查",
  path: "C:\\skills\\review",
  global: true,
  writable: true,
};

const projectSkill = {
  type: "skill",
  name: "项目约定",
  description: "团队约定",
  content: "遵循约定",
  path: "G:\\work\\.agents\\skills\\conventions",
  global: false,
  writable: false,
};

describe("SkillSettings", () => {
  beforeEach(() => {
    for (const fn of Object.values(storeState)) {
      fn.mockReset();
    }
    storeState.listSkills.mockResolvedValue([reviewSkill, projectSkill]);
    storeState.createSkill.mockResolvedValue(undefined);
    storeState.updateSkill.mockResolvedValue(undefined);
    storeState.deleteSkill.mockResolvedValue(undefined);
    storeState.exportSkill.mockResolvedValue({
      json: "{}",
      filename: "review.json",
    });
    storeState.importSkill.mockResolvedValue(2);
  });

  afterEach(cleanup);

  it("lists skills with scope and read-only state", async () => {
    render(<SkillSettings />);

    expect(await screen.findByText("代码审查")).toBeInTheDocument();
    expect(screen.getByText("项目约定")).toBeInTheDocument();
    expect(screen.getByText("全局")).toBeInTheDocument();
    expect(screen.getByText("工作区")).toBeInTheDocument();
    expect(screen.getByText("只读")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "删除 项目约定" }),
    ).not.toBeInTheDocument();
  });

  it("filters skills by name or description", async () => {
    render(<SkillSettings />);
    await screen.findByText("代码审查");

    fireEvent.change(screen.getByLabelText("搜索技能…"), {
      target: { value: "团队" },
    });

    expect(screen.getByText("项目约定")).toBeInTheDocument();
    expect(screen.queryByText("代码审查")).not.toBeInTheDocument();
  });

  it("creates a global skill", async () => {
    render(<SkillSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "新建技能" }));
    fireEvent.change(screen.getByLabelText("技能名称"), {
      target: { value: "发布说明" },
    });
    fireEvent.change(screen.getByLabelText("技能描述"), {
      target: { value: "生成发布说明" },
    });
    fireEvent.change(screen.getByLabelText("技能内容"), {
      target: { value: "汇总提交记录" },
    });
    fireEvent.change(screen.getByLabelText("保存位置"), {
      target: { value: "global" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存技能" }));

    await waitFor(() =>
      expect(storeState.createSkill).toHaveBeenCalledWith({
        name: "发布说明",
        description: "生成发布说明",
        content: "汇总提交记录",
        global: true,
      }),
    );
    expect(await screen.findByText("技能已保存")).toBeInTheDocument();
  });

  it("duplicates a skill under a new name", async () => {
    render(<SkillSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "复制技能" }));
    expect(screen.getByLabelText("名称")).toHaveValue("代码审查 副本");

    fireEvent.change(screen.getByLabelText("名称"), {
      target: { value: "代码审查 2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(storeState.createSkill).toHaveBeenCalledWith({
        name: "代码审查 2",
        description: "审查最近改动",
        content: "按清单审查",
        global: true,
      }),
    );
    expect(await screen.findByText("技能已保存")).toBeInTheDocument();
  });

  it("edits an existing skill", async () => {
    render(<SkillSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "编辑 代码审查" }));
    expect(screen.getByLabelText("技能名称")).toHaveValue("代码审查");

    fireEvent.change(screen.getByLabelText("技能名称"), {
      target: { value: "深度审查" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存技能" }));

    await waitFor(() =>
      expect(storeState.updateSkill).toHaveBeenCalledWith(reviewSkill, {
        name: "深度审查",
        description: "审查最近改动",
        content: "按清单审查",
      }),
    );
  });

  it("imports skills from JSON", async () => {
    render(<SkillSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "导入技能" }));
    fireEvent.change(screen.getByLabelText("技能 JSON"), {
      target: { value: '{"name":"reviewer"}' },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    await waitFor(() =>
      expect(storeState.importSkill).toHaveBeenCalledWith(
        '{"name":"reviewer"}',
        false,
      ),
    );
    expect(await screen.findByText("已导入 2 个技能")).toBeInTheDocument();
  });

  it("deletes a writable skill after confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<SkillSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "删除 代码审查" }),
    );

    await waitFor(() =>
      expect(storeState.deleteSkill).toHaveBeenCalledWith(reviewSkill),
    );
    confirm.mockRestore();
  });
});
