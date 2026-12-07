import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isFeatureEnabled, setFeatureEnabled } from "./features";
import {
  applyRuntimeConfig,
  fetchRuntimeConfig,
  loadAndApplyRuntimeConfig,
  parseRuntimeConfig,
} from "./runtimeConfig";

describe("runtime config", () => {
  beforeEach(() => {
    localStorage.clear();
    document.title = "Zoder";
  });

  afterEach(() => {
    setFeatureEnabled("Preview", true);
    localStorage.clear();
  });

  it("accepts the server payload and ignores unknown features", () => {
    const config = parseRuntimeConfig({
      version: " 0.1.1 ",
      readOnly: true,
      workspace: "C:\\work",
      branding: { name: " Team Zoder " },
      features: { Preview: false, LspDiagnostics: true, Unknown: false },
    });

    expect(config).toEqual({
      version: "0.1.1",
      readOnly: true,
      workspace: "C:\\work",
      branding: { name: "Team Zoder" },
      features: { Preview: false, LspDiagnostics: true },
    });
  });

  it("defaults optional fields and rejects malformed payloads", () => {
    expect(
      parseRuntimeConfig({ version: "0.1.1", features: { Preview: "off" } }),
    ).toBeNull();
    expect(
      parseRuntimeConfig({ version: "", branding: { name: "Zoder" } }),
    ).toBeNull();
    expect(
      parseRuntimeConfig({ version: "0.1.1", branding: { name: "" } }),
    ).toBeNull();

    expect(
      parseRuntimeConfig({ version: "0.1.1", features: { Preview: false } }),
    ).toEqual({
      version: "0.1.1",
      readOnly: false,
      branding: { name: "Zoder" },
      features: { Preview: false },
    });
  });

  it("applies feature overrides and the branding title", () => {
    applyRuntimeConfig({
      version: "0.1.1",
      readOnly: false,
      branding: { name: "Team Zoder" },
      features: { Preview: false },
    });

    expect(isFeatureEnabled("Preview")).toBe(false);
    expect(document.title).toBe("Team Zoder");
  });

  it("fetches config with the client token and falls back on failure", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ version: "0.1.1", features: { Preview: false } }),
    });

    const config = await fetchRuntimeConfig({
      baseUrl: "http://192.168.0.5:51789/acp",
      token: "client-token",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "http://192.168.0.5:51789/config.json",
      expect.objectContaining({
        headers: { Authorization: "Bearer client-token" },
        cache: "no-store",
      }),
    );
    expect(config?.features).toEqual({ Preview: false });

    const failed = await fetchRuntimeConfig({
      baseUrl: "http://192.168.0.5:51789/acp",
      fetchImpl: vi.fn().mockRejectedValue(new Error("offline")) as unknown as typeof fetch,
    });
    expect(failed).toBeNull();
  });

  it("applies a fetched config without blocking on invalid JSON", async () => {
    const applied = await loadAndApplyRuntimeConfig(
      "http://192.168.0.5:51789/acp",
      "client-token",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          version: "0.1.1",
          branding: { name: "Team Zoder" },
          features: { Preview: false },
        }),
      }) as unknown as typeof fetch,
    );

    expect(applied?.branding.name).toBe("Team Zoder");
    expect(isFeatureEnabled("Preview")).toBe(false);

    const invalid = await loadAndApplyRuntimeConfig(
      "http://192.168.0.5:51789/acp",
      "client-token",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => {
          throw new Error("bad json");
        },
      }) as unknown as typeof fetch,
    );
    expect(invalid).toBeNull();
  });
});
