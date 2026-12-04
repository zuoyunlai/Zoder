import { beforeEach, describe, expect, it, vi } from "vitest";

describe("migrateStorage", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it("moves legacy keys and rewrites provider ids", async () => {
    localStorage.setItem("rustcode.provider", "rustcode-glm");
    localStorage.setItem("rustcode.model.rustcode-glm", "glm-4-plus");
    localStorage.setItem("rustcode.workspace", "G:\\work");

    await import("./migrateStorage");

    expect(localStorage.getItem("zoder.provider")).toBe("zoder-glm");
    expect(localStorage.getItem("zoder.model.zoder-glm")).toBe("glm-4-plus");
    expect(localStorage.getItem("zoder.workspace")).toBe("G:\\work");
  });

  it("keeps an existing new key", async () => {
    localStorage.setItem("rustcode.provider", "rustcode-glm");
    localStorage.setItem("zoder.provider", "zoder-deepseek");

    await import("./migrateStorage");

    expect(localStorage.getItem("zoder.provider")).toBe("zoder-deepseek");
  });
});
