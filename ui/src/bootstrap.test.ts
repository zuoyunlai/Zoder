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

  it("exchanges the pairing token from the URL fragment", async () => {
    window.history.replaceState(
      {},
      "",
      "/#acp=ws://192.168.0.5:51789/acp&token=pair&cwd=C%3A%5Cwork",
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
    expect(window.location.hash).toBe("");
  });

  it("marks read-only pairing links", async () => {
    window.history.replaceState(
      {},
      "",
      "/#acp=ws://192.168.0.5:51789/acp&token=pair&cwd=C%3A%5Cwork&readonly=1",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ token: "client-token" }),
      }),
    );

    const bootstrap = await resolveBootstrap();

    expect(bootstrap.readOnly).toBe(true);
    expect(bootstrap.cwd).toBe("C:\\work");
  });

  it("still accepts legacy query-string links", async () => {    window.history.replaceState(
      {},
      "",
      "/?acp=ws://127.0.0.1:3284/acp&token=legacy&cwd=C%3A%5Cwork",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ token: "client-token" }),
      }),
    );

    const bootstrap = await resolveBootstrap();

    expect(bootstrap.token).toBe("client-token");
    expect(window.location.search).toBe("");
  });

  it("rejects when the pairing service is unreachable", async () => {
    window.history.replaceState(
      {},
      "",
      "/#acp=ws://127.0.0.1:3284/acp&token=dev-token",
    );
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

    await expect(resolveBootstrap()).rejects.toThrow("无法连接配对服务");
    expect(sessionStorage.length).toBe(0);
  });

  it("rejects when the gateway refuses the pairing token", async () => {
    window.history.replaceState(
      {},
      "",
      "/#acp=ws://127.0.0.1:3284/acp&token=dev-token",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 403 }),
    );

    await expect(resolveBootstrap()).rejects.toThrow("配对失败");
  });
});
