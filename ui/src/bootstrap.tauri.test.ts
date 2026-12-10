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
    });

    const bootstrap = await resolveBootstrap();

    expect(bootstrap.backendId).toBe("alpha");
    expect(bootstrap.cwd).toBe("C:\\work");
  });
});
