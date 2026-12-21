import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (): Promise<unknown> => ({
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
    expect(mocks.invoke).toHaveBeenCalledWith("check_update", {
      channel: "stable",
    });
    expect(release.version).toBe("0.2.0");
    expect(release.notes).toBe("notes");
    expect(release.installable).toBe(true);
  });

  it("reports the current version when the updater finds nothing", async () => {
    mocks.invoke.mockResolvedValueOnce(null);
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    const release = await fetchLatestRelease();

    expect(release.version).toBe("0.1.0");
    expect(release.installable).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("falls back to the GitHub release feed when the updater fails", async () => {
    mocks.invoke.mockRejectedValueOnce(new Error("no update endpoint"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: "v0.3.0",
          html_url: "https://github.com/zuoyunlai/Zoder/releases/tag/v0.3.0",
          body: "fallback",
        }),
      })),
    );

    const release = await fetchLatestRelease();

    expect(release.version).toBe("0.3.0");
    expect(release.notes).toBe("fallback");
    expect(release.installable).toBe(false);
    vi.unstubAllGlobals();
  });

  it("does not fall back to the stable feed when the preview updater fails", async () => {
    mocks.invoke.mockRejectedValueOnce(new Error("preview manifest missing"));
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    await expect(fetchLatestRelease(undefined, "preview")).rejects.toThrow(
      "preview manifest missing",
    );
    expect(fetcher).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("surfaces an error when both update sources fail", async () => {
    mocks.invoke.mockRejectedValueOnce(new Error("no update endpoint"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );

    await expect(fetchLatestRelease()).rejects.toThrow("offline");
    vi.unstubAllGlobals();
  });
});
