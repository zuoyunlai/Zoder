import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async () => ({
    version: "0.2.0",
    currentVersion: "0.1.0",
    body: "notes",
  })),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: mocks.invoke,
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: async () => "0.1.0",
}));

import { fetchLatestRelease } from "./update";

describe("native updater check", () => {
  it("uses the updater command inside Tauri", async () => {
    const release = await fetchLatestRelease();
    expect(mocks.invoke).toHaveBeenCalledWith("check_update");
    expect(release.version).toBe("0.2.0");
    expect(release.notes).toBe("notes");
  });
});
