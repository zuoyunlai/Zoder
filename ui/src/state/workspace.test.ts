import { beforeEach, describe, expect, it } from "vitest";
import type {
  PromptResponse,
  SessionNotification,
} from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import { createAppStore } from "./store";
import { saveWorkspace } from "../workspace";

class WorkspaceConnection implements AcpConnection {
  listed: string[] = [];
  created: string[] = [];
  loaded: string[] = [];

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions(cwd: string) {
    this.listed.push(cwd);
    return { sessions: [] } as never;
  }
  async newSession(cwd: string) {
    this.created.push(cwd);
    return { sessionId: "s1" } as never;
  }
  async loadSession(_sessionId: string, cwd: string) {
    this.loaded.push(cwd);
    return {} as never;
  }
  async prompt(): Promise<PromptResponse> {
    return new Promise<PromptResponse>(() => {});
  }
  async cancel() {}
  async setMode() {
    return {};
  }
  async setConfigOption() {
    return { configOptions: [] };
  }
  onSessionUpdate(_handler: (notification: SessionNotification) => void) {}
  onPermissionRequest() {}
  onClosed() {}
  close() {}
}

function makeStore(connection: WorkspaceConnection) {
  return createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\fallback",
  });
}

describe("workspace state", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("uses the persisted workspace for session calls", async () => {
    saveWorkspace("C:\\proj");
    const connection = new WorkspaceConnection();
    const store = makeStore(connection);

    await store.getState().init();
    expect(store.getState().workspace).toBe("C:\\proj");
    expect(connection.listed).toContain("C:\\proj");

    await store.getState().newSession();
    expect(connection.created).toContain("C:\\proj");

    await store.getState().openSession("s1");
    expect(connection.loaded).toContain("C:\\proj");
  });

  it("resets the session and reloads the list when switching workspace", async () => {
    const connection = new WorkspaceConnection();
    const store = makeStore(connection);
    await store.getState().init();

    await store.getState().newSession();
    expect(store.getState().currentId).toBe("s1");

    await store.getState().setWorkspace("D:\\other");

    expect(store.getState().workspace).toBe("D:\\other");
    expect(store.getState().currentId).toBeNull();
    expect(store.getState().items).toHaveLength(0);
    expect(connection.listed.at(-1)).toBe("D:\\other");
  });

  it("ignores workspace switches while streaming", async () => {
    const connection = new WorkspaceConnection();
    const store = makeStore(connection);
    await store.getState().init();
    store.setState({ status: "streaming" });

    await store.getState().setWorkspace("E:\\blocked");

    expect(store.getState().workspace).not.toBe("E:\\blocked");
    expect(store.getState().status).toBe("streaming");
  });

  it("initializes the connection before listing when switching first", async () => {
    const events: string[] = [];
    class OrderedConnection extends WorkspaceConnection {
      async initialize() {
        events.push("initialize");
        return { protocolVersion: 1 };
      }
      async listSessions(cwd: string) {
        events.push(`list:${cwd}`);
        return { sessions: [] } as never;
      }
    }

    const store = createAppStore(async () => new OrderedConnection(), {
      acpUrl: "ws://127.0.0.1:1/acp",
      token: "token",
      cwd: "C:\\fallback",
    });

    await store.getState().setWorkspace("D:\\fresh");

    expect(events[0]).toBe("initialize");
    expect(events[1]).toBe("list:D:\\fresh");
  });
});
