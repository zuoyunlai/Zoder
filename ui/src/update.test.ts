import { describe, expect, it, vi } from "vitest";
import {
  compareVersions,
  fetchLatestRelease,
  isNewerVersion,
  normalizeVersion,
} from "./update";

describe("version helpers", () => {
  it("normalizes v prefixes", () => {
    expect(normalizeVersion("v0.2.0")).toBe("0.2.0");
    expect(normalizeVersion(" 1.0.0 ")).toBe("1.0.0");
  });

  it("compares numeric version segments", () => {
    expect(compareVersions("0.2.0", "0.1.0")).toBeGreaterThan(0);
    expect(compareVersions("0.1.0", "0.1.0")).toBe(0);
    expect(compareVersions("0.1.9", "0.2.0")).toBeLessThan(0);
    expect(compareVersions("1.0", "1.0.1")).toBeLessThan(0);
  });

  it("detects newer releases and ignores prereleases", () => {
    expect(isNewerVersion("v0.2.0", "0.1.0")).toBe(true);
    expect(isNewerVersion("0.1.0", "0.1.0")).toBe(false);
    expect(isNewerVersion("v0.2.0-beta.1", "0.1.0")).toBe(true);
  });
});

describe("fetchLatestRelease", () => {
  it("reads the latest GitHub release", async () => {
    const fetcher = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: "v0.2.0",
        html_url: "https://github.com/zuoyunlai/Zoder/releases/tag/v0.2.0",
        name: "Zoder 0.2.0",
        body: "更新内容",
        published_at: "2026-12-06T00:00:00Z",
      }),
    })) as unknown as typeof fetch;

    const release = await fetchLatestRelease(fetcher);

    expect(fetcher).toHaveBeenCalledWith(
      "https://api.github.com/repos/zuoyunlai/Zoder/releases/latest",
      expect.objectContaining({ headers: expect.any(Object) }),
    );
    expect(release).toEqual({
      version: "0.2.0",
      url: "https://github.com/zuoyunlai/Zoder/releases/tag/v0.2.0",
      name: "Zoder 0.2.0",
      notes: "更新内容",
      publishedAt: "2026-12-06T00:00:00Z",
      installable: false,
    });
  });

  it("reports HTTP and malformed responses", async () => {
    const failing = vi.fn(async () => ({
      ok: false,
      status: 403,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    await expect(fetchLatestRelease(failing)).rejects.toThrow("403");

    const malformed = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    await expect(fetchLatestRelease(malformed)).rejects.toThrow(
      "无效的版本信息",
    );
  });
});
