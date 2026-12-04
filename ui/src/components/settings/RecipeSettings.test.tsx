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
    listRecipes: vi.fn(),
    saveRecipe: vi.fn(),
    deleteRecipe: vi.fn(),
    listExtensions: vi.fn(),
    configOptions: [] as unknown,
  },
}));

vi.mock("../../state/store", () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}));

import { RecipeSettings } from "./RecipeSettings";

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
    storeState.listRecipes.mockReset();
    storeState.saveRecipe.mockReset();
    storeState.deleteRecipe.mockReset();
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
  });

  it("starts a chat from a recipe", async () => {
    const onStart = vi.fn();
    render(<RecipeSettings onStart={onStart} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "开始对话 代码审查" }),
    );

    expect(onStart).toHaveBeenCalledWith("code-review");
  });

  it("creates a recipe from title, description, and message", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "新建配方" }));
    fireEvent.change(screen.getByLabelText("配方标题"), {
      target: { value: "发布说明" },
    });
    fireEvent.change(screen.getByLabelText("配方描述"), {
      target: { value: "生成发布说明" },
    });
    fireEvent.change(screen.getByLabelText("配方消息"), {
      target: { value: "根据提交记录生成发布说明" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存配方" }));

    await waitFor(() =>
      expect(storeState.saveRecipe).toHaveBeenCalledWith(
        expect.objectContaining({
          version: "1.0.0",
          title: "发布说明",
          description: "生成发布说明",
          prompt: "根据提交记录生成发布说明",
        }),
        undefined,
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
    expect(screen.getByLabelText("配方消息")).toHaveValue("请审查当前改动");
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

    expect(screen.getByLabelText("参数名 1")).toHaveValue("path");
    expect(screen.getByLabelText("参数名 2")).toHaveValue("branch");
  });

  it("adds an activity button", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "新建配方" }));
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
    fireEvent.change(screen.getByLabelText("配方消息"), {
      target: { value: "使用 developer 扩展" },
    });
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
