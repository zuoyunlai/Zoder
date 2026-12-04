import { describe, expect, it } from "vitest";
import { PROVIDERS, providerById, providerByShortName } from "./providers";

describe("provider catalog", () => {
  it("lists the six supported providers", () => {
    expect(PROVIDERS.map((provider) => provider.id)).toEqual([
      "rustcode-deepseek",
      "rustcode-qwen",
      "rustcode-glm",
      "rustcode-kimi",
      "rustcode-doubao",
      "rustcode-minimax",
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
    expect(providerById("rustcode-glm")?.shortName).toBe("glm");
    expect(providerByShortName("kimi")?.displayName).toBe("Kimi");
    expect(providerByShortName("minimax")?.displayName).toBe("MiniMax（编程套餐）");
    expect(providerById("missing")).toBeUndefined();
  });
});
