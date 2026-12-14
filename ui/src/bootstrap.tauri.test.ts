import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: invokeMock,
}));

import { resolveBootstrap } from "./bootstrap";

describe("tauri bootstrap", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    sessionStorage.clear();
  });

  it("keeps the backend id returned by the desktop backend", async () => {
    invokeMock.mockResolvedValue({
      acpUrl: "ws://127.0.0.1:1/acp",
      token: "ticket",
      cwd: "C:\\work",
      backendId: "alpha",
      backendKind: "stdio",
      generation: 3,
    });

    const bootstrap = await resolveBootstrap();

    expect(bootstrap.backendId).toBe("alpha");
    expect(bootstrap.cwd).toBe("C:\\work");
  });

  it("carries the backend kind and reconnect generation to the store", async () => {
    invokeMock.mockResolvedValue({
      acpUrl: "ws://127.0.0.1:1/acp",
      token: "ticket",
      cwd: "C:\\work",
      backendId: "alpha",
      backendKind: "websocket",
      generation: 5,
    });

    const bootstrap = await resolveBootstrap();

    expect(bootstrap.backendKind).toBe("websocket");
    expect(bootstrap.generation).toBe(5);
    expect(invokeMock).toHaveBeenCalledWith("bootstrap");
  });

  it("never persists the desktop payload into the web session storage", async () => {
    invokeMock.mockResolvedValue({
      acpUrl: "ws://127.0.0.1:1/acp",
      token: "ticket",
      cwd: "C:\\work",
      backendId: "alpha",
      backendKind: "stdio",
      generation: 3,
    });

    await resolveBootstrap();

    // The desktop branch is a pass-through of the Rust payload; the two web
    // branches are the only ones that write `zoder.bootstrap`, and they are
    // the only ones that read it back through `storedBootstrap()`. The desktop
    // path must not drop the pairing token into web storage on its way past.
    expect(sessionStorage.getItem("zoder.bootstrap")).toBeNull();
  });
});
