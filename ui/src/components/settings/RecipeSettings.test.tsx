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
    title: "代码审查",
    description: "审查最近的改动",
    prompt: "请审查当前改动",
  },
  file_path: "C:\\recipes\\code-review.yaml",
  last_modified: "2026-12-04T00:00:00Z",
  schedule_cron: "0 9 * * *",
  slash_command: "review",
};

describe("RecipeSettings", () => {
  beforeEach(() => {
    storeState.listRecipes.mockReset();
    storeState.saveRecipe.mockReset();
    storeState.deleteRecipe.mockReset();
    storeState.listRecipes.mockResolvedValue([recipe]);
    storeState.saveRecipe.mockResolvedValue("code-review");
    storeState.deleteRecipe.mockResolvedValue(undefined);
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

  it("creates a recipe from title, description, and prompt", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "新建配方" }));
    fireEvent.change(screen.getByLabelText("配方标题"), {
      target: { value: "发布说明" },
    });
    fireEvent.change(screen.getByLabelText("配方描述"), {
      target: { value: "生成发布说明" },
    });
    fireEvent.change(screen.getByLabelText("配方提示词"), {
      target: { value: "根据提交记录生成发布说明" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存配方" }));

    await waitFor(() =>
      expect(storeState.saveRecipe).toHaveBeenCalledWith(
        {
          title: "发布说明",
          description: "生成发布说明",
          prompt: "根据提交记录生成发布说明",
        },
        undefined,
      ),
    );
    expect(await screen.findByText("配方已保存")).toBeInTheDocument();
  });

  it("edits an existing recipe", async () => {
    render(<RecipeSettings />);
    await screen.findByText("代码审查");

    fireEvent.click(screen.getByRole("button", { name: "编辑 代码审查" }));
    expect(screen.getByLabelText("配方标题")).toHaveValue("代码审查");
    expect(screen.getByLabelText("配方提示词")).toHaveValue("请审查当前改动");

    fireEvent.change(screen.getByLabelText("配方标题"), {
      target: { value: "深度审查" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存配方" }));

    await waitFor(() =>
      expect(storeState.saveRecipe).toHaveBeenCalledWith(
        {
          title: "深度审查",
          description: "审查最近的改动",
          prompt: "请审查当前改动",
        },
        "code-review",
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
