import { beforeEach, describe, expect, it } from "vitest";
import type { RecipeDefinition } from "./recipes";
import {
  loadRecipeSources,
  recipeHash,
  RECIPE_SOURCES_KEY,
  recipeSourceFor,
  recordRecipeImport,
  recordRecipeSave,
  removeRecipeSource,
} from "./recipeSources";

const recipe: RecipeDefinition = {
  version: "1.0.0",
  title: "代码审查",
  description: "审查改动",
  instructions: "检查 {{path}}",
  settings: { goose_model: "deepseek-chat" },
};

describe("recipe sources", () => {
  beforeEach(() => {
    localStorage.clear();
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
    await recordRecipeImport("code-review", recipe, "deeplink");
    const imported = recipeSourceFor("code-review");

    expect(imported?.source).toBe("deeplink");
    expect(imported?.originalHash).toBe(imported?.savedHash);

    await recordRecipeSave("code-review", {
      ...recipe,
      instructions: "检查全部改动",
    });
    const saved = recipeSourceFor("code-review");

    expect(saved?.originalHash).toBe(imported?.originalHash);
    expect(saved?.savedHash).not.toBe(imported?.savedHash);
  });

  it("removes a source and tolerates malformed storage", async () => {
    localStorage.setItem(RECIPE_SOURCES_KEY, "not json");
    expect(loadRecipeSources()).toEqual({});

    await recordRecipeImport("code-review", recipe, "content");
    removeRecipeSource("code-review");
    expect(loadRecipeSources()).toEqual({});
  });
});
