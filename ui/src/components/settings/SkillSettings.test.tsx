import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";

const { storeState, lockMocks, invokeMock, runProbeMock } = vi.hoisted(() => ({
  storeState: {
    listSkills: vi.fn(),
    listSkillLayers: vi.fn(),
    createSkill: vi.fn(),
    updateSkill: vi.fn(),
    deleteSkill: vi.fn(),
    exportSkill: vi.fn(),
    importSkill: vi.fn(),
    listTools: vi.fn(),
    currentId: undefined as string | undefined,
    workspace: "G:\\work",
  },
  lockMocks: {
    load: vi.fn(),
    save: vi.fn(),
    record: vi.fn(),
    recordMany: vi.fn(),
    remove: vi.fn(),
  },
  invokeMock: vi.fn(),
  runProbeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: () => true,
}));

vi.mock("../../state/store", () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}));

vi.mock("../../skillsLock", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../skillsLock")>();
  return {
    ...actual,
    loadSkillsLock: lockMocks.load,
    saveSkillsLock: lockMocks.save,
    replaceSkillsLock: lockMocks.save,
    recordSkillLock: lockMocks.record,
    recordSkillLocks: lockMocks.recordMany,
    removeSkillLock: lockMocks.remove,
  };
});

vi.mock("../../skillProbe", () => ({
  runSkillProbe: runProbeMock,
}));

import { SkillSettings } from "./SkillSettings";
import { renderWithShortcuts as render } from "../../test-utils";
import {
  configurePlatformCapabilities,
  resetPlatformCapabilities,
} from "../../platform/policy";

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
    for (const fn of [
      storeState.listSkills,
      storeState.listSkillLayers,
      storeState.createSkill,
      storeState.updateSkill,
      storeState.deleteSkill,
      storeState.exportSkill,
      storeState.importSkill,
      storeState.listTools,
      lockMocks.load,
      lockMocks.save,
      lockMocks.record,
      lockMocks.recordMany,
      lockMocks.remove,
      invokeMock,
      runProbeMock,
    ]) {
      fn.mockReset();
    }
    configurePlatformCapabilities({ desktop: true });
    localStorage.clear();
    storeState.listSkills.mockResolvedValue([reviewSkill, projectSkill]);
    storeState.listSkillLayers.mockResolvedValue([reviewSkill, projectSkill]);
    storeState.createSkill.mockResolvedValue(undefined);
    storeState.updateSkill.mockResolvedValue(undefined);
    storeState.deleteSkill.mockResolvedValue(undefined);
    storeState.exportSkill.mockResolvedValue({
      json: "{}",
      filename: "review.json",
    });
    storeState.importSkill.mockResolvedValue([
      { ...projectSkill, name: "导入一" },
      { ...projectSkill, name: "导入二" },
    ]);
    storeState.currentId = undefined;
    storeState.listTools.mockResolvedValue([]);
    lockMocks.load.mockResolvedValue(null);
    lockMocks.save.mockResolvedValue(undefined);
    lockMocks.record.mockResolvedValue(undefined);
    lockMocks.recordMany.mockResolvedValue(undefined);
    lockMocks.remove.mockResolvedValue(undefined);
  });

  afterEach(() => {
    resetPlatformCapabilities();
    cleanup();
  });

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

  it("warns when a skill allows a tool the session does not provide", async () => {
    storeState.currentId = "s1";
    storeState.listTools.mockResolvedValue([
      { name: "read", description: "", parameters: [], inputSchema: {} },
    ]);
    storeState.listSkills.mockResolvedValue([
      {
        ...reviewSkill,
        name: "工具技能",
        properties: { "allowed-tools": ["read", "missing_tool"] },
      },
    ]);
    render(<SkillSettings />);

    expect(
      await screen.findByText("工具不可用：missing_tool"),
    ).toBeInTheDocument();
  });

  it("labels the winning skill layer", async () => {
    storeState.listSkills.mockResolvedValue([
      {
        ...reviewSkill,
        name: "内置技能",
        path: "builtin://skills/builtin",
        type: "builtinSkill",
      },
    ]);
    render(<SkillSettings />);

    expect(await screen.findByText("内置技能")).toBeInTheDocument();
    expect(screen.getByText("内置")).toBeInTheDocument();
  });

  it("shows shadowed skills from the layered query", async () => {
    storeState.listSkillLayers.mockResolvedValue([
      {
        ...projectSkill,
        path: "C:\\Users\\me\\.agents\\skills\\项目约定",
        global: true,
        properties: { shadowed: true },
      },
    ]);
    render(<SkillSettings />);

    expect(
      await screen.findByText("被覆盖的技能（1）"),
    ).toBeInTheDocument();
    expect(screen.getByText("被覆盖")).toBeInTheDocument();
  });

  it("shows and updates the project skill lock", async () => {
    render(<SkillSettings />);

    expect(
      await screen.findByText("尚未锁定项目技能。"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "更新技能锁" }));

    await waitFor(() => expect(lockMocks.save).toHaveBeenCalledTimes(1));
    const lock = lockMocks.save.mock.calls[0][1];
    expect(lock.version).toBe(1);
    expect(Object.keys(lock.skills)).toEqual(["项目约定"]);
    expect(
      await screen.findByText("已锁定 1/1 个项目技能"),
    ).toBeInTheDocument();
  });

  it("reports a changed locked skill", async () => {
    lockMocks.load.mockResolvedValue({
      version: 1,
      skills: { 项目约定: { hash: "outdated" } },
    });

    render(<SkillSettings />);

    expect(await screen.findByText("1 个技能已修改")).toBeInTheDocument();
  });

  it("rejects a duplicate name from the other scope", async () => {
    render(<SkillSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "新建技能" }));
    fireEvent.change(screen.getByLabelText("技能名称"), {
      target: { value: "代码审查" },
    });
    fireEvent.change(screen.getByLabelText("技能内容"), {
      target: { value: "按清单执行" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存技能" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "同名技能已存在于全局",
    );
    expect(storeState.createSkill).not.toHaveBeenCalled();
  });

  it("shows skill lint warnings before saving", async () => {
    render(<SkillSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "新建技能" }));
    fireEvent.change(screen.getByLabelText("技能描述"), {
      target: { value: "审查代码：第一步阅读 diff，然后列出问题。" },
    });
    fireEvent.change(screen.getByLabelText("技能内容"), {
      target: { value: "调用 bash 执行检查。" },
    });

    expect(screen.getByLabelText("技能检查")).toHaveTextContent(
      "描述只写何时使用，不要总结流程",
    );
    expect(screen.getByLabelText("技能检查")).toHaveTextContent(
      "技能正文建议描述动作而不是具体工具名，便于跨后端复用",
    );
  });

  it("filters skills by name or description", async () => {    render(<SkillSettings />);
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

  it("loads the built-in offline skill example", async () => {
    render(<SkillSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "导入技能" }));
    fireEvent.click(screen.getByRole("button", { name: "内置示例" }));

    expect(
      (screen.getByLabelText("技能 JSON") as HTMLTextAreaElement).value,
    ).toContain("offline-example");
  });

  it("caches a downloaded skill collection", async () => {
    invokeMock.mockResolvedValue("{}");
    render(<SkillSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "导入技能" }));
    fireEvent.change(screen.getByLabelText("技能合集地址"), {
      target: { value: "https://example.com/skills.json" },
    });
    fireEvent.click(screen.getByRole("button", { name: "从 URL 导入" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("fetch_skill_collection", {
        url: "https://example.com/skills.json",
      }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("技能 JSON")).toHaveValue("{}"),
    );
    expect(
      localStorage.getItem(
        "zoder.skillCollection.https://example.com/skills.json",
      ),
    ).toContain("{}");
  });

  it("falls back to the cached collection when the download fails", async () => {
    invokeMock.mockRejectedValue(new Error("offline"));
    localStorage.setItem(
      "zoder.skillCollection.https://example.com/skills.json",
      JSON.stringify({
        text: "cached skills",
        savedAt: "2026-12-08T00:00:00Z",
      }),
    );
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<SkillSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "导入技能" }));
    fireEvent.change(screen.getByLabelText("技能合集地址"), {
      target: { value: "https://example.com/skills.json" },
    });
    fireEvent.click(screen.getByRole("button", { name: "从 URL 导入" }));

    await waitFor(() => expect(confirm).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByLabelText("技能 JSON")).toHaveValue("cached skills"),
    );
    confirm.mockRestore();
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

  it("asks before overwriting a skill changed outside the lock", async () => {
    const writable = {
      ...projectSkill,
      name: "本地约定",
      path: "G:\\work\\.agents\\skills\\local",
      writable: true,
    };
    storeState.listSkills.mockResolvedValue([reviewSkill, writable]);
    lockMocks.load.mockResolvedValue({
      version: 1,
      skills: { 本地约定: { hash: "outdated" } },
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    render(<SkillSettings />);
    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 本地约定" }),
    );
    fireEvent.change(screen.getByLabelText("技能内容"), {
      target: { value: "新内容" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存技能" }));

    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(String(confirm.mock.calls[0][0])).toContain("外部修改");
    expect(storeState.updateSkill).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("records a lock after editing a project skill", async () => {
    const writable = {
      ...projectSkill,
      name: "本地约定",
      path: "G:\\work\\.agents\\skills\\local",
      writable: true,
    };
    storeState.listSkills.mockResolvedValue([reviewSkill, writable]);
    lockMocks.load.mockResolvedValue({
      version: 1,
      skills: { 本地约定: { hash: "outdated" } },
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    render(<SkillSettings />);
    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 本地约定" }),
    );
    fireEvent.change(screen.getByLabelText("技能内容"), {
      target: { value: "新内容" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存技能" }));

    await waitFor(() =>
      expect(lockMocks.record).toHaveBeenCalledWith(
        "G:\\work",
        expect.objectContaining({ name: "本地约定" }),
      ),
    );
    confirm.mockRestore();
  });

  it("warns and removes the lock when deleting a changed skill", async () => {
    const writable = {
      ...projectSkill,
      name: "本地约定",
      path: "G:\\work\\.agents\\skills\\local",
      writable: true,
    };
    storeState.listSkills.mockResolvedValue([reviewSkill, writable]);
    lockMocks.load.mockResolvedValue({
      version: 1,
      skills: { 本地约定: { hash: "outdated" } },
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    render(<SkillSettings />);
    fireEvent.click(
      await screen.findByRole("button", { name: "删除 本地约定" }),
    );

    await waitFor(() =>
      expect(storeState.deleteSkill).toHaveBeenCalledWith(writable),
    );
    expect(String(confirm.mock.calls[0][0])).toContain("外部修改");
    expect(lockMocks.remove).toHaveBeenCalledWith("G:\\work", "本地约定");
    confirm.mockRestore();
  });

  it("keeps the saved skill when the lock update fails", async () => {
    const writable = {
      ...projectSkill,
      name: "本地约定",
      path: "G:\\work\\.agents\\skills\\local",
      writable: true,
    };
    storeState.listSkills.mockResolvedValue([reviewSkill, writable]);
    lockMocks.record.mockRejectedValue(new Error("disk full"));

    render(<SkillSettings />);
    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 本地约定" }),
    );
    fireEvent.change(screen.getByLabelText("技能内容"), {
      target: { value: "新内容" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存技能" }));

    await waitFor(() =>
      expect(storeState.updateSkill).toHaveBeenCalledWith(
        writable,
        expect.objectContaining({ name: "本地约定" }),
      ),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "技能锁更新失败",
    );
    expect(screen.getByText("技能已保存")).toBeInTheDocument();
  });

  it("records imported project skill locks", async () => {
    render(<SkillSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "导入技能" }));
    fireEvent.change(screen.getByLabelText("技能 JSON"), {
      target: { value: '{"name":"reviewer"}' },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    await waitFor(() =>
      expect(lockMocks.recordMany).toHaveBeenCalledWith(
        "G:\\work",
        expect.any(Array),
        "import",
      ),
    );
  });

  it("rejects imported skills outside the workspace", async () => {
    storeState.importSkill.mockResolvedValue([
      { ...projectSkill, path: "C:\\outside\\skill" },
    ]);

    render(<SkillSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "导入技能" }));
    fireEvent.change(screen.getByLabelText("技能 JSON"), {
      target: { value: '{"name":"reviewer"}' },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("工作区外");
    expect(lockMocks.recordMany).not.toHaveBeenCalled();
  });

  it("runs a trigger test for the draft", async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === "start_skill_probe") {
        return Promise.resolve({
          probeId: "p1",
          acpUrl: "ws://127.0.0.1:1/acp#ticket-auth",
          ticket: "t",
          cwd: "G:\\probe",
          timeoutSecs: 60,
        });
      }
      return Promise.resolve(undefined);
    });
    runProbeMock.mockResolvedValue({
      verdict: "before-code",
      loadedSkills: ["代码审查"],
    });

    render(<SkillSettings />);
    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 代码审查" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "开始测试" }));

    expect(await screen.findByText(/写代码前加载/)).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith(
      "start_skill_probe",
      expect.objectContaining({
        request: expect.objectContaining({ name: "代码审查" }),
      }),
    );
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("stop_skill_probe", {
        probeId: "p1",
      }),
    );
  });

  it("clears the previous verdict when switching drafts", async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === "start_skill_probe") {
        return Promise.resolve({
          probeId: "p1",
          acpUrl: "ws://127.0.0.1:1/acp#ticket-auth",
          ticket: "t",
          cwd: "G:\\probe",
          timeoutSecs: 60,
        });
      }
      return Promise.resolve(undefined);
    });
    runProbeMock.mockResolvedValue({
      verdict: "before-code",
      loadedSkills: ["代码审查"],
    });

    render(<SkillSettings />);
    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 代码审查" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "开始测试" }));
    expect(await screen.findByText(/写代码前加载/)).toBeInTheDocument();

    fireEvent.click(
      screen.getAllByRole("button", { name: "取消" }).at(-1)!,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 代码审查" }),
    );

    expect(screen.queryByText(/写代码前加载/)).not.toBeInTheDocument();
  });

  it("cancels a probe that is still starting", async () => {
    const startProbe: { resolve?: (value: unknown) => void } = {};
    invokeMock.mockImplementation((command: string) => {
      if (command === "start_skill_probe") {
        return new Promise((resolve) => {
          startProbe.resolve = resolve;
        });
      }
      return Promise.resolve(undefined);
    });

    render(<SkillSettings />);
    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 代码审查" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "开始测试" }));
    fireEvent.click(screen.getByRole("button", { name: "取消测试" }));
    startProbe.resolve?.({
      probeId: "p1",
      acpUrl: "ws://127.0.0.1:1/acp#ticket-auth",
      ticket: "t",
      cwd: "G:\\probe",
      timeoutSecs: 60,
    });

    expect(await screen.findByText("已取消")).toBeInTheDocument();
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("stop_skill_probe", {
        probeId: "p1",
      }),
    );
    expect(runProbeMock).not.toHaveBeenCalled();
  });

  it("stops an active probe on unmount", async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === "start_skill_probe") {
        return Promise.resolve({
          probeId: "p1",
          acpUrl: "ws://127.0.0.1:1/acp#ticket-auth",
          ticket: "t",
          cwd: "G:\\probe",
          timeoutSecs: 60,
        });
      }
      return Promise.resolve(undefined);
    });
    runProbeMock.mockReturnValue(new Promise(() => {}));

    const { unmount } = render(<SkillSettings />);
    fireEvent.click(
      await screen.findByRole("button", { name: "编辑 代码审查" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "开始测试" }));
    await waitFor(() => expect(runProbeMock).toHaveBeenCalled());
    unmount();

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("stop_skill_probe", {
        probeId: "p1",
      }),
    );
  });
});
