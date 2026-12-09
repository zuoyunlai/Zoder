import { describe, expect, it } from "vitest";
import {
  bundleManifest,
  parseBundle,
  parseCatalog,
  recipeBundleItem,
  skillBundleItem,
  verifyBundle,
} from "./bundles";
import type { RecipeDefinition } from "./recipes";

const recipe: RecipeDefinition = {
  version: "1.0.0",
  title: "审查",
  description: "审查改动",
  instructions: "检查",
};

describe("bundles", () => {
  it("builds and verifies skill and recipe items", async () => {
    const skill = await skillBundleItem("review", '{"name":"review"}');
    const recipeItem = await recipeBundleItem("review", recipe);
    const bundle = bundleManifest(
      { name: "team", title: "团队包" },
      [skill, recipeItem],
    );

    await expect(verifyBundle(bundle)).resolves.toBeUndefined();
    const parsed = parseBundle(JSON.stringify(bundle));
    expect(parsed.items).toHaveLength(2);
    await expect(verifyBundle(parsed)).resolves.toBeUndefined();
  });

  it("rejects tampered payloads", async () => {
    const skill = await skillBundleItem("review", '{"name":"review"}');
    const bundle = bundleManifest({ name: "team", title: "团队包" }, [skill]);
    bundle.items[0] = { ...skill, data: '{"name":"tampered"}' };

    await expect(verifyBundle(bundle)).rejects.toThrow(/哈希不匹配/);
  });

  it("rejects malformed bundles and catalogs", () => {
    expect(() => parseBundle("not json")).toThrow();
    expect(() =>
      parseBundle(
        JSON.stringify({
          version: 1,
          name: "x",
          title: "X",
          items: [{ kind: "other", name: "a", hash: "b" }],
        }),
      ),
    ).toThrow(/kind/);

    const catalog = parseCatalog(
      JSON.stringify({
        version: 1,
        bundles: [
          { name: "team", title: "团队", url: "https://example.com/b.json" },
        ],
      }),
    );
    expect(catalog.bundles[0].name).toBe("team");

    expect(() =>
      parseCatalog(
        JSON.stringify({
          version: 1,
          bundles: [{ name: "team", title: "团队", url: "file:///x" }],
        }),
      ),
    ).toThrow(/http/);
  });
});
