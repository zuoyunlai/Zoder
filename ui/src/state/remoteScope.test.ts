import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionNotification } from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import { createAppStore } from "./store";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(
    async (_command: string, ..._args: unknown[]): Promise<unknown> => undefined,
  ),
}));

// `connectRemote` refuses to dial on a non-desktop runtime, so the harness has to
// claim Tauri or every assertion below would pass for the wrong reason.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: () => true,
}));

class DeadConnection implements AcpConnection {
  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return { sessions: [] } as never;
  }
  async newSession() {
    return { sessionId: "s1" } as never;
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
    return { configOptions: [] } as never;
  }
  async listTools() {
    return [] as never;
  }
  onSessionUpdate(_handler: (notification: SessionNotification) => void) {}
  onPermissionRequest() {}
  onClosed() {}
  close() {}
}

function harness() {
  const store = createAppStore(async () => new DeadConnection(), {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\Users\\dev\\local-project",
  });
  store.setState({ workspaceScope: "local", workspace: "C:\\Users\\dev\\local-project" });
  return store;
}

function calls(command: string): unknown[][] {
  return invokeMock.mock.calls.filter(([name]) => name === command);
}

afterEach(() => {
  invokeMock.mockReset();
});

describe("remote scope handover", () => {
  it("enters the remote scope on the path the backend returned", async () => {
    // FR-005: entering remote is unconditional, and the directory comes from
    // `remote_connect`'s answer rather than from the profile, which may have been
    // edited without ever being connected.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/project/from-server";
      return undefined;
    });
    const store = harness();

    await expect(store.getState().connectRemote("dev")).resolves.toBe(true);

    const state = store.getState();
    expect(state.remoteState).toBe("connected");
    expect(state.workspaceScope).toBe("remote");
    expect(state.workspace).toBe("/srv/project/from-server");
  });

  it("gives the workspace back to local on disconnect", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/project/from-server";
      return undefined;
    });
    const store = harness();
    await store.getState().connectRemote("dev");
    expect(store.getState().workspaceScope).toBe("remote");

    await store.getState().disconnectRemote();

    const state = store.getState();
    expect(state.remoteState).toBe("idle");
    expect(state.workspaceScope).toBe("local");
    expect(state.workspace).toBe("C:\\Users\\dev\\local-project");
  });

  it("follows an idle event back to local even without a disconnect call", async () => {
    // The Rust side can drop the session on its own; `remote://changed` is the
    // only notice the UI gets, and the scope must not stay pinned to a remote
    // directory whose ssh child is gone (FR-011).
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/project/from-server";
      return undefined;
    });
    const store = harness();
    await store.getState().connectRemote("dev");

    store.getState().applyRemoteStatus({ state: "idle" });

    expect(store.getState().workspaceScope).toBe("local");
    expect(store.getState().remoteState).toBe("idle");
  });

  it("disconnects the previous session before dialling another", async () => {
    // AC-002 / AC-012 care about this order specifically: reconnecting without
    // letting go first leaves the old ssh.exe alive past its authorised session.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/one";
      return undefined;
    });
    const store = harness();
    await store.getState().connectRemote("one");
    invokeMock.mockClear();
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/two";
      return undefined;
    });

    await store.getState().connectRemote("two");

    const names = invokeMock.mock.calls.map(([name]) => name);
    expect(names.indexOf("remote_disconnect")).toBeLessThan(
      names.indexOf("remote_connect"),
    );
    expect(store.getState().workspace).toBe("/srv/two");
    expect(calls("remote_disconnect")).toHaveLength(1);
  });

  it("never paints a raw stderr rejection as the reason", async () => {
    // NFR-005: `remote_connect` rejects with the child's own words. The store
    // classifies through the event channel instead, so the raw string stays out.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") {
        throw new Error("Permission denied (publickey,password). /home/dev/.ssh/id_ed25519");
      }
      return undefined;
    });
    const store = harness();

    await expect(store.getState().connectRemote("dev")).resolves.toBe(false);

    const state = store.getState();
    expect(state.remoteState).toBe("error");
    expect(state.workspaceScope).toBe("local");
    expect(JSON.stringify(state.remoteError)).not.toContain("id_ed25519");
  });

  it("leaves the scope untouched when the dial is refused before spawning", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") throw new Error("后端配置已变更，请重新确认信任");
      return undefined;
    });
    const store = harness();

    await expect(store.getState().connectRemote("dev")).resolves.toBe(false);

    expect(store.getState().workspaceScope).toBe("local");
    expect(store.getState().workspace).toBe("C:\\Users\\dev\\local-project");
  });
});
