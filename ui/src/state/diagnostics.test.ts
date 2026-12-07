import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AcpConnection } from "../acp/connection";
import { createAppStore } from "./store";

class DiagnosticsConnection implements AcpConnection {
  getDiagnostics = vi.fn(async () => ({
    system: { provider: "deepseek" },
    errors: [],
  }));

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return { sessions: [] } as never;
  }
  async newSession() {
    return { sessionId: "s1", modes: {}, configOptions: [] } as never;
  }
  async loadSession() {
    return {} as never;
  }
  async prompt() {
    return { stopReason: "end_turn" } as never;
  }
  async cancel() {}
  async setMode() {
    return {};
  }
  async setConfigOption() {
    return { configOptions: [] };
  }
  onSessionUpdate() {}
  onPermissionRequest() {}
  onClosed() {}
  close() {}
}

async function readyStore(connection = new DiagnosticsConnection()) {
  const store = createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\",
  });
  await store.getState().init();
  return { store, connection };
}

describe("session diagnostics", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("requests diagnostics for the current session", async () => {
    const { store, connection } = await readyStore();
    await store.getState().newSession();

    const report = await store.getState().getDiagnostics("full");

    expect(connection.getDiagnostics).toHaveBeenCalledWith("s1", "full");
    expect(report).toEqual({ system: { provider: "deepseek" }, errors: [] });
  });

  it("requires an active session", async () => {
    const { store } = await readyStore();

    await expect(store.getState().getDiagnostics("summary")).rejects.toThrow(
      "请先选择会话",
    );
  });

  it("reports when the backend has no diagnostics support", async () => {
    const connection = new DiagnosticsConnection();
    connection.getDiagnostics = undefined as never;
    const { store } = await readyStore(connection);
    await store.getState().newSession();

    await expect(store.getState().getDiagnostics("summary")).rejects.toThrow(
      /诊断/,
    );
  });
});
