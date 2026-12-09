import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RecipeDefinition } from "./recipes";
import {
  loadRecipeSources,
  recipeHash,
  recipeSourceFor,
  recordRecipeImport,
  recordRecipeSave,
  removeRecipeSource,
  resetRecipeSourcesCache,
} from "./recipeSources";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

const recipe: RecipeDefinition = {
  version: "1.0.0",
  title: "代码审查",
  description: "审查改动",
  instructions: "检查 {{path}}",
  settings: { goose_model: "deepseek-chat" },
};

describe("recipe sources", () => {
  beforeEach(() => {
    resetRecipeSourcesCache();
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string) =>
      command === "read_recipe_sources"
        ? Promise.resolve("{}")
        : Promise.resolve(undefined),
    );
  });

  it("hashes recipes deterministically regardless of key order", async () => {
    const reordered: RecipeDefinition = {
      instructions: "检查 {{path}}",
      description: "审查改动",
      title: "代码审查",
      version: "1.0.0",
      settings: { goose_model: "deepseek-chat" },
    };

    expect(await recipeHash(recipe)).toBe(await recipeHash(reordered));
    expect(await recipeHash({ ...recipe, title: "另一个" })).not.toBe(
      await recipeHash(recipe),
    );
  });

  it("records import provenance and keeps the original hash across saves", async () => {
    await recordRecipeImport(
      "code-review",
      recipe,
      "goose://recipe?config=abc",
      "deeplink",
    );
    const imported = recipeSourceFor("code-review");

    expect(imported?.sourceKind).toBe("deeplink");
    expect(imported?.source).toContain("config=abc");
    expect(imported?.originalHash).toBe(imported?.savedHash);

    await recordRecipeSave("code-review", {
      ...recipe,
      instructions: "检查全部改动",
    });
    const saved = recipeSourceFor("code-review");

    expect(saved?.originalHash).toBe(imported?.originalHash);
    expect(saved?.savedHash).not.toBe(imported?.savedHash);
    expect(invokeMock).toHaveBeenCalledWith(
      "write_recipe_sources",
      expect.objectContaining({ content: expect.any(String) }),
    );
  });

  it("removes a source and tolerates malformed stored content", async () => {
    invokeMock.mockResolvedValueOnce("not json");
    expect(await loadRecipeSources()).toEqual({});

    resetRecipeSourcesCache();
    await recordRecipeImport("code-review", recipe, "content", "content");
    await removeRecipeSource("code-review");
    expect(recipeSourceFor("code-review")).toBeUndefined();
  });
});
