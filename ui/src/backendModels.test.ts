import { beforeEach, describe, expect, it } from "vitest";
import { loadBackendModels, saveBackendModels } from "./backendModels";

describe("backend model cache", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("stores the model options a backend advertised", () => {
    saveBackendModels("claude", [
      {
        id: "model",
        currentValue: "claude-sonnet-5",
        options: [
          { value: "claude-sonnet-5", name: "Sonnet 5" },
          { value: "claude-opus-5" },
        ],
      },
    ]);

    const cached = loadBackendModels("claude");
    expect(cached?.models).toEqual([
      { value: "claude-sonnet-5", name: "Sonnet 5" },
      { value: "claude-opus-5", name: "claude-opus-5" },
    ]);
    expect(cached?.updatedAt).not.toBe("");
    expect(loadBackendModels("codex")).toBeNull();
  });

  it("keeps separate model lists per backend", () => {
    saveBackendModels("claude", [
      { id: "model", options: [{ value: "claude-sonnet-5" }] },
    ]);
    saveBackendModels("codex", [
      { id: "model", options: [{ value: "gpt-5-codex" }] },
    ]);

    expect(loadBackendModels("claude")?.models[0].value).toBe(
      "claude-sonnet-5",
    );
    expect(loadBackendModels("codex")?.models[0].value).toBe("gpt-5-codex");
  });

  it("ignores config options without a model select", () => {
    saveBackendModels("claude", [
      { id: "model", options: [{ value: "claude-sonnet-5" }] },
    ]);
    saveBackendModels("claude", [{ id: "mode", options: [] }]);
    saveBackendModels("claude", null);
    saveBackendModels("claude", [{ id: "model", options: [] }]);

    expect(loadBackendModels("claude")?.models).toEqual([
      { value: "claude-sonnet-5", name: "claude-sonnet-5" },
    ]);
  });
});
