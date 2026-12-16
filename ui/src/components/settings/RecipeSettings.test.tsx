import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";

const { storeState, invokeMock } = vi.hoisted(() => ({
  storeState: {
    listRecipes: vi.fn(),
    saveRecipe: vi.fn(),
    deleteRecipe: vi.fn(),
    decodeRecipe: vi.fn(),
    encodeRecipe: vi.fn(),
    recipeToYaml: vi.fn(),
    workspace: "G:\\work",
    parseRecipe: vi.fn(),
    listExtensions: vi.fn(),
    configOptions: [] as unknown,
  },
  invokeMock: vi.fn(),
}));

vi.mock("../../state/store", () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: () => true,
}));

import { RecipeSettings } from "./RecipeSettings";
import { renderWithShortcuts as render } from "../../test-utils";
import { resetRecipeSourcesCache } from "../../recipeSources";

let sourceStore = "{}";

const recipe = {
  id: "code-review",
  recipe: {
    version: "1.0.0",
    title: "代码审查",
    description: "审查最近的改动",
    instructions: "检查 {{path}}",
    prompt: "请审查当前改动",
    activities: ["检查全部改动"],
    parameters: [
      {
        key: "path",
        input_type: "string",
        requirement: "required",
        description: "路径",
      },
    ],
    settings: {
      goose_provider: "rustcode-deepseek",
      goose_model: "deepseek-chat",
      temperature: 0.2,
    },
    extensions: [{ type: "platform", name: "developer" }],
    response: {
      json_schema: {
        type: "object",
        properties: { summary: { type: "string" } },
      },
    },
    sub_recipes: [
      {
        name: "security",
        path: "./security.yaml",
        description: "安全扫描",
        sequential_when_repeated: true,
      },
    ],
  },
  file_path: "C:\\recipes\\code-review.yaml",
  last_modified: "2026-12-04T00:00:00Z",
  schedule_cron: "0 9 * * *",
  slash_command: "review",
};

const developerExtension = {
  extension: {
    type: "platform",
    name: "developer",
    display_name: "Developer",
    description: "Write and edit files",
  },
  enabled: true,
  configKey: "developer",
};

describe("RecipeSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    sourceStore = "{}";
    resetRecipeSourcesCache();
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string) =>
      command === "read_recipe_sources"
        ? Promise.resolve(sourceStore)
        : Promise.resolve(undefined),
    );
    storeState.listRecipes.mockReset();
    storeState.saveRecipe.mockReset();
    storeState.deleteRecipe.mockReset();
    storeState.decodeRecipe.mockReset();
    storeState.parseRecipe.mockReset();
    storeState.listExtensions.mockReset();
    storeState.listRecipes.mockResolvedValue([recipe]);
    storeState.saveRecipe.mockResolvedValue("code-review");
    storeState.deleteRecipe.mockResolvedValue(undefined);
    storeState.listExtensions.mockResolvedValue({
      extensions: [developerExtension],
      warnings: [],
    });
  });

  afterEach(cleanup);

  it("lists recipes with their schedule and slash command", async () => {
    render(<RecipeSettings />);

    expect(await screen.findByText("代码审查")).toBeInTheDocument();
    expect(screen.getByText("审查最近的改动")).toBeInTheDocument();
    expect(screen.getByText("定时")).toBeInTheDocument();
    expect(screen.getByText("/review")).toBeInTheDocument();
    expect(screen.queryByText(/缺少扩展/)).not.toBeInTheDocument();
  });

  it("warns when a recipe references an extension that is not installed", async () => {
    storeState.listRecipes.mockResolvedValue([
      {
        ...recipe,
        id: "missing-ext",
        recipe: {
          ...recipe.recipe,
          title: "缺失扩展配方",
          extensions: [{ type: "stdio", name: "missing-ext" }],
        },
      },
    ]);
    render(<RecipeSettings />);

    expect(
      await screen.findByText("缺少扩展：missing-ext"),
    ).toBeInTheDocument();
  });

  it("shows an empty state when the recipe search misses", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.change(screen.getByLabelText("搜索配方…"), {
      target: { value: "zzz" },
    });

    expect(screen.getByText("未找到配方")).toBeInTheDocument();
  });

  it("starts a chat from a recipe", async () => {
    const onStart = vi.fn();
    render(<RecipeSettings onStart={onStart} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "开始对话 代码审查" }),
    );

    expect(onStart).toHaveBeenCalledWith("code-review");
  });

  it("creates a recipe from its required fields", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "新建配方" }));
    fireEvent.change(screen.getByLabelText("配方标题"), {
      target: { value: "发布说明" },
    });
    fireEvent.change(screen.getByLabelText("配方描述"), {
      target: { value: "生成发布说明" },
    });
    fireEvent.change(screen.getByLabelText("配方指令"), {
      target: { value: "根据提交记录生成发布说明" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存配方" }));

    await waitFor(() =>
      expect(storeState.saveRecipe).toHaveBeenCalledWith(
        expect.objectContaining({
          version: "1.0.0",
          title: "发布说明",
          description: "生成发布说明",
          instructions: "根据提交记录生成发布说明",
        }),
        undefined,
      ),
    );
    expect(storeState.saveRecipe.mock.calls[0][0].prompt).toBeUndefined();
    expect(await screen.findByText("配方已保存")).toBeInTheDocument();
  });

  it("duplicates a recipe under a new title", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "复制配方" }));
    expect(screen.getByLabelText("名称")).toHaveValue("代码审查 副本");

    fireEvent.change(screen.getByLabelText("名称"), {
      target: { value: "代码审查 2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(storeState.saveRecipe).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "代码审查 2",
          description: "审查最近的改动",
        }),
      ),
    );
    expect(await screen.findByText("配方已保存")).toBeInTheDocument();
  });

  it("edits a recipe and preserves its extended fields", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "编辑 代码审查" }));
    expect(screen.getByLabelText("配方标题")).toHaveValue("代码审查");
    expect(screen.getByLabelText("配方指令")).toHaveValue("检查 {{path}}");
    expect(screen.getByLabelText("初始提示词")).toHaveValue("请审查当前改动");
    fireEvent.click(screen.getByRole("button", { name: "高级选项" }));
    expect(screen.getByLabelText("配方提供商")).toHaveValue(
      "rustcode-deepseek",
    );
    expect(screen.getByLabelText("配方模型")).toHaveValue("deepseek-chat");
    expect(screen.getByLabelText("删除活动 1")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("配方标题"), {
      target: { value: "深度审查" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存配方" }));

    await waitFor(() =>
      expect(storeState.saveRecipe).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "深度审查",
          instructions: "检查 {{path}}",
          prompt: "请审查当前改动",
          activities: ["检查全部改动"],
          settings: {
            goose_provider: "rustcode-deepseek",
            goose_model: "deepseek-chat",
            temperature: 0.2,
          },
        }),
        "code-review",
      ),
    );
  });

  it("auto-detects parameters from the instructions", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "新建配方" }));
    fireEvent.change(screen.getByLabelText("配方指令"), {
      target: { value: "检查 {{path}} 和 {{branch}}" },
    });
    fireEvent.click(screen.getByRole("button", { name: "高级选项" }));

    expect(screen.getByLabelText("参数名 1")).toHaveValue("path");
    expect(screen.getByLabelText("参数名 2")).toHaveValue("branch");
  });

  it("adds an activity button", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "新建配方" }));
    fireEvent.click(screen.getByRole("button", { name: "高级选项" }));
    fireEvent.change(screen.getByLabelText("新活动"), {
      target: { value: "总结本次改动" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加活动" }));

    expect(screen.getByText("总结本次改动")).toBeInTheDocument();
  });

  it("saves selected extensions and provider settings", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "新建配方" }));
    fireEvent.change(screen.getByLabelText("配方标题"), {
      target: { value: "带扩展的配方" },
    });
    fireEvent.change(screen.getByLabelText("配方描述"), {
      target: { value: "扩展测试" },
    });
    fireEvent.change(screen.getByLabelText("配方指令"), {
      target: { value: "使用 developer 扩展" },
    });
    fireEvent.click(screen.getByRole("button", { name: "高级选项" }));
    fireEvent.change(screen.getByLabelText("配方提供商"), {
      target: { value: "rustcode-minimax" },
    });
    fireEvent.click(screen.getByLabelText("配方扩展 Developer"));
    fireEvent.click(screen.getByRole("button", { name: "保存配方" }));

    await waitFor(() =>
      expect(storeState.saveRecipe).toHaveBeenCalledWith(
        expect.objectContaining({
          settings: { goose_provider: "rustcode-minimax" },
          extensions: [
            expect.objectContaining({
              type: "platform",
              name: "developer",
            }),
          ],
        }),
        undefined,
      ),
    );
  });

  it("imports a recipe from pasted content", async () => {
    const imported = {
      version: "1.0.0",
      title: "导入的配方",
      description: "从文件导入",
      instructions: "执行导入的指令",
    };
    storeState.parseRecipe.mockResolvedValue(imported);
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "导入配方" }));
    fireEvent.change(screen.getByLabelText("配方文件内容"), {
      target: { value: "title: 导入的配方" },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    await waitFor(() =>
      expect(storeState.parseRecipe).toHaveBeenCalledWith(
        "title: 导入的配方",
      ),
    );
    expect(storeState.saveRecipe).toHaveBeenCalledWith(imported);
    expect(await screen.findByText("配方已导入")).toBeInTheDocument();
    await waitFor(() => {
      const write = invokeMock.mock.calls.find(
        ([command]) => command === "write_recipe_sources",
      );
      expect(
        JSON.parse((write?.[1] as { content: string }).content)["code-review"],
      ).toMatchObject({ sourceKind: "content" });
    });
  });

  it("refuses to delete a recipe modified after import", async () => {
    sourceStore = JSON.stringify({
      "code-review": {
        originalHash: "original",
        savedHash: "changed",
        source: "goose://recipe?config=abc",
        sourceKind: "deeplink",
        importedAt: "2026-12-09T00:00:00Z",
      },
    });
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "删除 代码审查" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "已取消删除",
    );
    expect(storeState.deleteRecipe).not.toHaveBeenCalled();
  });

  it("re-imports a recipe from its recorded link", async () => {
    sourceStore = JSON.stringify({
      "code-review": {
        originalHash: "old",
        savedHash: "old",
        source: "goose://recipe?config=abc",
        sourceKind: "deeplink",
        importedAt: "2026-12-09T00:00:00Z",
      },
    });
    const updated = {
      ...recipe.recipe,
      instructions: "检查更新后的改动",
    };
    storeState.decodeRecipe.mockResolvedValue(updated);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "编辑 代码审查" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "检查链接更新" }),
    );

    await waitFor(() =>
      expect(storeState.saveRecipe).toHaveBeenCalledWith(
        updated,
        "code-review",
      ),
    );
    expect(await screen.findByText("已从链接重新导入配方")).toBeInTheDocument();
    confirm.mockRestore();
  });

  it("re-imports a text-sourced recipe over the same id", async () => {
    sourceStore = JSON.stringify({
      "code-review": {
        originalHash: "old",
        savedHash: "old",
        source: "content",
        sourceKind: "content",
        importedAt: "2026-12-09T00:00:00Z",
      },
    });
    const updated = {
      ...recipe.recipe,
      instructions: "文本更新后的指令",
    };
    storeState.parseRecipe.mockResolvedValue(updated);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "编辑 代码审查" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "重新导入文本" }),
    );
    fireEvent.change(screen.getByLabelText("配方文件内容"), {
      target: { value: "title: 代码审查" },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    await waitFor(() =>
      expect(storeState.saveRecipe).toHaveBeenCalledWith(
        updated,
        "code-review",
      ),
    );
    expect(await screen.findByText("配方已重新导入")).toBeInTheDocument();
    confirm.mockRestore();
  });

  it("asks before importing a recipe that starts local commands", async () => {
    const imported = {
      version: "1.0.0",
      title: "导入的配方",
      description: "从文件导入",
      instructions: "执行导入的指令",
      extensions: [
        { type: "stdio", name: "shell", cmd: "powershell.exe" },
      ],
    };
    storeState.parseRecipe.mockResolvedValue(imported);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "导入配方" }));
    fireEvent.change(screen.getByLabelText("配方文件内容"), {
      target: { value: "title: 导入的配方" },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(String(confirm.mock.calls[0][0])).toContain("powershell.exe");
    expect(storeState.saveRecipe).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("asks before overwriting a recipe modified outside the editor", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "编辑 代码审查" }));
    storeState.listRecipes.mockResolvedValue([
      { ...recipe, last_modified: "2026-12-06T00:00:00Z" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "保存配方" }));

    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(String(confirm.mock.calls[0][0])).toContain("外部修改");
    expect(storeState.saveRecipe).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("saves an existing recipe as a copy", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "编辑 代码审查" }));
    fireEvent.click(screen.getByRole("button", { name: "另存为副本" }));
    expect(screen.getByLabelText("配方标题")).toHaveValue("代码审查 副本");

    fireEvent.click(screen.getByRole("button", { name: "保存配方" }));

    await waitFor(() =>
      expect(storeState.saveRecipe).toHaveBeenCalledWith(
        expect.objectContaining({ title: "代码审查 副本" }),
        undefined,
      ),
    );
  });

  it("imports a recipe with only built-in extensions without prompting", async () => {
    const imported = {
      version: "1.0.0",
      title: "导入的配方",
      description: "从文件导入",
      instructions: "执行导入的指令",
      extensions: [{ type: "platform", name: "developer" }],
    };
    storeState.parseRecipe.mockResolvedValue(imported);
    const confirm = vi.spyOn(window, "confirm");
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "导入配方" }));
    fireEvent.change(screen.getByLabelText("配方文件内容"), {
      target: { value: "title: 导入的配方" },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    await waitFor(() =>
      expect(storeState.saveRecipe).toHaveBeenCalledWith(imported),
    );
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("saves the response JSON schema", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "编辑 代码审查" }));
    fireEvent.click(screen.getByRole("button", { name: "高级选项" }));
    fireEvent.click(screen.getByRole("button", { name: "打开编辑器" }));
    const schema = screen.getByLabelText("响应 JSON Schema") as HTMLTextAreaElement;
    expect(schema.value).toContain("summary");

    fireEvent.change(schema, {
      target: { value: '{"type":"array"}' },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存配方" }));

    await waitFor(() =>
      expect(storeState.saveRecipe).toHaveBeenCalledWith(
        expect.objectContaining({
          response: { json_schema: { type: "array" } },
        }),
        "code-review",
      ),
    );
  });

  it("adds an existing sub-recipe", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "编辑 代码审查" }));
    fireEvent.click(screen.getByRole("button", { name: "高级选项" }));
    fireEvent.click(screen.getByRole("button", { name: "添加已有" }));
    fireEvent.change(screen.getByLabelText("子配方名称"), {
      target: { value: "lint" },
    });
    fireEvent.change(screen.getByLabelText("子配方路径"), {
      target: { value: "./lint.yaml" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    fireEvent.click(screen.getByRole("button", { name: "保存配方" }));

    await waitFor(() =>
      expect(storeState.saveRecipe).toHaveBeenCalledWith(
        expect.objectContaining({
          sub_recipes: expect.arrayContaining([
            expect.objectContaining({
              name: "lint",
              path: "./lint.yaml",
            }),
            expect.objectContaining({ name: "security" }),
          ]),
        }),
        "code-review",
      ),
    );
  });

  it("copies a recipe link", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    storeState.encodeRecipe.mockResolvedValue("goose://recipe?config=abc");

    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(
      screen.getByRole("button", { name: "复制链接 代码审查" }),
    );

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("goose://recipe?config=abc"),
    );
    expect(await screen.findByText("已复制配方链接")).toBeInTheDocument();
  });

  it("warns when deleting a recipe modified outside the editor", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<RecipeSettings />);
    await screen.findByText("代码审查");
    storeState.listRecipes.mockResolvedValue([
      { ...recipe, last_modified: "2026-12-06T00:00:00Z" },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "删除 代码审查" }));

    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(String(confirm.mock.calls[0][0])).toContain("外部修改");
    expect(storeState.deleteRecipe).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("deletes a recipe after confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<RecipeSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "删除 代码审查" }),
    );

    await waitFor(() =>
      expect(storeState.deleteRecipe).toHaveBeenCalledWith("code-review"),
    );
    confirm.mockRestore();
  });
});
