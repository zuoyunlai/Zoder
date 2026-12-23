import { describe, expect, it } from "vitest";
import {
  promptLanguageInstruction,
  systemPromptTransport,
} from "./promptLanguage";

describe("promptLanguageInstruction", () => {
  it("returns null when the preference is off", () => {
    expect(promptLanguageInstruction("off", "zh")).toBeNull();
    expect(promptLanguageInstruction("off", "en")).toBeNull();
  });

  it("follows the UI language for the ui preference", () => {
    expect(promptLanguageInstruction("ui", "zh")).toContain("Chinese");
    expect(promptLanguageInstruction("ui", "en")).toContain("English");
  });

  it("uses the explicit language over the UI language", () => {
    expect(promptLanguageInstruction("zh", "en")).toContain("Chinese");
    expect(promptLanguageInstruction("en", "zh")).toContain("English");
  });
});

describe("systemPromptTransport", () => {
  it("reads the goose capability marker", () => {
    expect(systemPromptTransport({ _meta: { goose: {} } })).toBe("goose");
  });

  it("reads the standard session capability", () => {
    expect(
      systemPromptTransport({ sessionCapabilities: { systemPrompt: {} } }),
    ).toBe("standard");
  });

  it("returns null when nothing is declared", () => {
    expect(systemPromptTransport(null)).toBeNull();
    expect(systemPromptTransport({})).toBeNull();
    expect(
      systemPromptTransport({ sessionCapabilities: { systemPrompt: null } }),
    ).toBeNull();
  });
});
