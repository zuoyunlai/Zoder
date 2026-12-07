import { describe, expect, it, vi } from "vitest";
import type { AcpConnection } from "../acp/connection";
import { createAppStore } from "./store";

class ReadOnlyConnection implements AcpConnection {
  prompt = vi.fn(async () => ({ stopReason: "end_turn" }) as never);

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

async function readOnlyStore() {
  const connection = new ReadOnlyConnection();
  const store = createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\",
    readOnly: true,
  });
  await store.getState().init();
  return { store, connection };
}

describe("read-only sessions", () => {
  it("marks the store read-only from bootstrap", async () => {
    const { store } = await readOnlyStore();
    expect(store.getState().readOnly).toBe(true);
  });

  it("refuses prompts and session creation", async () => {
    const { store, connection } = await readOnlyStore();

    await store.getState().send("hello");

    expect(store.getState().error).toBe("只读连接无法发送消息");
    expect(connection.prompt).not.toHaveBeenCalled();

    await store.getState().newSession();
    expect(store.getState().error).toBe("只读连接无法创建会话");
  });
});
