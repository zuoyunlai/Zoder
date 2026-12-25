import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionNotification } from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import type { Bootstrap } from "../bootstrap";

const invokeMock = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
);

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: invokeMock,
}));

import { createAppStore } from "./store";

class FakeConnection implements AcpConnection {
  listCalls = 0;
  loaded: string[] = [];

  constructor(private readonly sessionIds: string[]) {}

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    this.listCalls += 1;
    return {
      sessions: this.sessionIds.map((sessionId) => ({ sessionId })),
    } as never;
  }
  async loadSession(sessionId: string) {
    this.loaded.push(sessionId);
    return {} as never;
  }
  async newSession() {
    return { sessionId: "new" } as never;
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
  onSessionUpdate(_handler: (notification: SessionNotification) => void) {}
  onPermissionRequest() {}
  onClosed() {}
  close() {}
}

function boot(generation: number): Bootstrap {
  return {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "ticket",
    cwd: "C:\\work",
    backendId: "bundled",
    backendKind: "bundled",
    workspaceScope: "local",
    generation,
    incarnation: 1,
  };
}

function mockCommands() {
  invokeMock.mockImplementation(async (...args: unknown[]) => {
    const command = String(args[0]);
    if (command === "thread_list") return { version: 1, threads: [] };
    if (command === "workspace_trust_status") return "trusted";
    return undefined;
  });
}

afterEach(() => {
  invokeMock.mockReset();
});

describe("provider config hot reload (differentiation-visibility FR-005)", () => {
  it("restarts the bundled backend and reloads the current session in place", async () => {
    mockCommands();
    let generation = 1;
    const connections: FakeConnection[] = [];
    const store = createAppStore(
      async () => {
        const conn = new FakeConnection(["s1"]);
        connections.push(conn);
        return conn;
      },
      async () => boot(generation),
    );

    await store.getState().init();
    const workspaceBefore = store.getState().workspace;
    store.setState({ currentId: "s1" });
    generation = 2;

    const result = await store.getState().reloadAfterProviderChange();

    expect(result.status).toBe("applied");
    expect(invokeMock).toHaveBeenCalledWith("restart_backend");
    expect(connections).toHaveLength(2);
    expect(store.getState().workspace).toBe(workspaceBefore);
    expect(store.getState().currentId).toBe("s1");
    expect(connections[1]?.loaded).toContain("s1");

    // The ready event for the new generation must not trigger the hard reset.
    store.getState().applyBackendStatus({
      generation: 2,
      activeId: "bundled",
      kind: "bundled",
      state: "ready",
    });
    expect(store.getState().currentId).toBe("s1");
    expect(store.getState().workspace).toBe(workspaceBefore);
  });

  it("defers the reload until a streaming turn finishes", async () => {
    vi.useFakeTimers();
    try {
      mockCommands();
      let generation = 1;
      const connections: FakeConnection[] = [];
      const store = createAppStore(
        async () => {
          const conn = new FakeConnection(["s1"]);
          connections.push(conn);
          return conn;
        },
        async () => boot(generation),
      );
      await store.getState().init();
      store.setState({ status: "streaming", currentId: "s1" });
      generation = 2;

      const first = await store.getState().reloadAfterProviderChange();
      expect(first.status).toBe("deferred");
      expect(invokeMock).not.toHaveBeenCalledWith("restart_backend");

      store.setState({ status: "ready" });
      await vi.advanceTimersByTimeAsync(600);
      expect(invokeMock).toHaveBeenCalledWith("restart_backend");
      expect(connections).toHaveLength(2);
      expect(store.getState().currentId).toBe("s1");
      expect(store.getState().workspace).toBe("C:\\work");
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips restarting when an external backend is active", async () => {
    mockCommands();
    const store = createAppStore(
      async () => new FakeConnection([]),
      async () => ({
        ...boot(1),
        backendId: "claude",
        backendKind: "stdio",
      }),
    );
    await store.getState().init();
    const result = await store.getState().reloadAfterProviderChange();
    expect(result.status).toBe("skipped");
    expect(invokeMock).not.toHaveBeenCalledWith("restart_backend");
  });
});
