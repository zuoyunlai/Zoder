import { beforeEach, describe, expect, it } from "vitest";
import {
  PROVIDERS,
  loadLastModel,
  loadLastProvider,
  providerById,
  providerByShortName,
  saveLastModel,
  saveLastProvider,
  visibleProviderOptions,
} from "./providers";

describe("provider catalog", () => {
  it("lists the six supported providers", () => {
    expect(PROVIDERS.map((provider) => provider.id)).toEqual([
      "zoder-deepseek",
      "zoder-qwen",
      "zoder-glm",
      "zoder-kimi",
      "zoder-doubao",
      "zoder-minimax",
    ]);
    expect(PROVIDERS.map((provider) => provider.keyEnv)).toEqual([
      "DEEPSEEK_API_KEY",
      "DASHSCOPE_API_KEY",
      "ZHIPU_API_KEY",
      "MOONSHOT_API_KEY",
      "ARK_API_KEY",
      "MINIMAX_API_KEY",
    ]);
    for (const provider of PROVIDERS) {
      expect(provider.capabilities).toMatchObject({
        nativeTools: expect.any(Boolean),
        parallelTools: expect.any(Boolean),
        thinking: expect.any(Boolean),
        strictJson: expect.any(Boolean),
      });
    }
  });

  it("looks up by id and short name", () => {
    expect(providerById("zoder-glm")?.shortName).toBe("glm");
    expect(providerByShortName("kimi")?.displayName).toBe("Kimi");
    expect(providerByShortName("minimax")?.displayName).toBe("MiniMax（编程套餐）");
    expect(providerById("missing")).toBeUndefined();
  });
});

describe("visibleProviderOptions", () => {
  const options = [
    { value: "zoder-deepseek", name: "DeepSeek" },
    { value: "anthropic", name: "Anthropic" },
    { value: "zoder-glm", name: "GLM" },
  ];

  it("keeps configured providers and the current one", () => {
    expect(
      visibleProviderOptions(
        options,
        new Set(["zoder-deepseek"]),
        "zoder-glm",
      ),
    ).toEqual([options[0], options[2]]);
  });

  it("does not filter before the configured list is loaded", () => {
    expect(visibleProviderOptions(options, null, "anthropic")).toEqual(options);
  });
});

describe("provider preferences", () => {  beforeEach(() => {
    localStorage.clear();
  });

  it("persists the last model per provider", () => {
    saveLastModel("zoder-glm", "glm-4-plus");
    saveLastProvider("zoder-glm");

    expect(loadLastModel("zoder-glm")).toBe("glm-4-plus");
    expect(loadLastModel("zoder-deepseek")).toBeNull();
    expect(loadLastProvider()).toBe("zoder-glm");
  });

  it("migrates legacy per-provider model keys", () => {
    localStorage.setItem("zoder.model.zoder-glm", "glm-4-plus");

    expect(loadLastModel("zoder-glm")).toBe("glm-4-plus");
    const stored = JSON.parse(
      localStorage.getItem("zoder.lastModels") ?? "{}",
    ).value;
    expect(stored["zoder-glm"]).toBe("glm-4-plus");
  });
});
