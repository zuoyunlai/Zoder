import { describe, expect, it } from "vitest";
import { lookupModelMetadata, suggestContextLimit } from "./modelMetadata";

describe("model metadata", () => {
  it("matches exact and prefixed model ids", () => {
    expect(lookupModelMetadata("deepseek-flash")?.contextLimit).toBe(1048576);
    expect(lookupModelMetadata("deepseek-v4-pro")?.contextLimit).toBe(1048576);
    expect(lookupModelMetadata("deepseek-chat")).toBeNull();
    expect(
      lookupModelMetadata("anthropic/claude-sonnet-5-20260101")?.contextLimit,
    ).toBe(200000);
    expect(lookupModelMetadata("GPT-4o")?.contextLimit).toBe(128000);
  });

  it("returns a self-authored family badge", () => {
    expect(lookupModelMetadata("deepseek-flash")?.badge).toBe("DS");
    expect(lookupModelMetadata("deepseek-v4-pro")?.family).toBe("DeepSeek");
    expect(lookupModelMetadata("openai/gpt-4o")?.badge).toBe("G");
    expect(lookupModelMetadata("anthropic/claude-sonnet-5")?.family).toBe(
      "Claude",
    );
    expect(lookupModelMetadata("qwen3-max")?.tone).toContain("violet");
  });

  it("returns null for unknown models", () => {
    expect(lookupModelMetadata("my-local-model")).toBeNull();
    expect(lookupModelMetadata("")).toBeNull();
  });

  it("suggests a limit only when the field is empty or still auto-filled", () => {
    expect(suggestContextLimit("", "", "deepseek-flash")).toBe("1048576");
    expect(
      suggestContextLimit("openai/gpt-4o", "128000", "claude-sonnet-5"),
    ).toBe("200000");
    expect(
      suggestContextLimit("openai/gpt-4o", "64000", "claude-sonnet-5"),
    ).toBe("64000");
    expect(
      suggestContextLimit("deepseek-flash", "1048576", "my-local-model"),
    ).toBe("1048576");
    expect(
      suggestContextLimit("openai/gpt-4o", "64000", "deepseek-v4-pro"),
    ).toBe("64000");
  });
});
