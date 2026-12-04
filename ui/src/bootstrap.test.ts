import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(),
}));

import { resolveBootstrap } from "./bootstrap";

describe("browser bootstrap", () => {
  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exchanges the pairing token for a client token", async () => {
    window.history.replaceState(
      {},
      "",
      "/?acp=ws://192.168.0.5:51789/acp&token=pair&cwd=C%3A%5Cwork",
    );
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ token: "client-token" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const bootstrap = await resolveBootstrap();

    expect(bootstrap).toEqual({
      acpUrl: "ws://192.168.0.5:51789/acp",
      token: "client-token",
      cwd: "C:\\work",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://192.168.0.5:51789/pair",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("falls back to the link token when the exchange is unavailable", async () => {
    window.history.replaceState(
      {},
      "",
      "/?acp=ws://127.0.0.1:3284/acp&token=dev-token",
    );
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

    const bootstrap = await resolveBootstrap();

    expect(bootstrap.token).toBe("dev-token");
  });
});
