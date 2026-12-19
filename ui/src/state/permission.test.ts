import { describe, expect, it } from "vitest";
import type {
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import { createAppStore } from "./store";

class PermissionConnection implements AcpConnection {
  lastResponse: RequestPermissionResponse | null = null;
  responsesBySession = new Map<string, RequestPermissionResponse>();
  private permissionHandler:
    | ((request: RequestPermissionRequest) => Promise<RequestPermissionResponse>)
    | null = null;

  emitPermission(
    sessionId: string,
    title: string,
  ): Promise<RequestPermissionResponse> {
    if (!this.permissionHandler) {
      throw new Error("permission handler is not registered");
    }
    const pending = this.permissionHandler({
      sessionId,
      toolCall: {
        toolCallId: `t-${sessionId}`,
        title,
        kind: "execute",
        rawInput: { command: title },
        content: [],
      },
      options: [
        { optionId: "allow_once", name: "允许一次", kind: "allow_once" },
        { optionId: "reject_once", name: "拒绝", kind: "reject_once" },
      ],
    });
    void pending.then((response) => {
      this.responsesBySession.set(sessionId, response);
    });
    return pending;
  }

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

  async prompt(): Promise<PromptResponse> {
    if (!this.permissionHandler) {
      throw new Error("permission handler is not registered");
    }
    this.lastResponse = await this.permissionHandler({
      sessionId: "s1",
      toolCall: {
        toolCallId: "t1",
        title: "rm -rf temp",
        kind: "execute",
        rawInput: { command: "rm -rf temp" },
        content: [
          {
            type: "content",
            content: {
              type: "text",
              text: "Command policy: shared state (rule: git push)",
            },
          },
          {
            type: "content",
            content: {
              type: "text",
              text: "second line",
            },
          },
        ],
      },
      options: [
        { optionId: "allow_once", name: "允许一次", kind: "allow_once" },
        { optionId: "reject_once", name: "拒绝", kind: "reject_once" },
      ],
    });
    return { stopReason: "end_turn" } as PromptResponse;
  }

  async cancel() {}
  async setMode() {
    return {};
  }
  async setConfigOption() {
    return { configOptions: [] };
  }
  onSessionUpdate() {}
  onPermissionRequest(
    handler: (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>,
  ) {
    this.permissionHandler = handler;
  }
  onClosed() {}
  close() {}
}

function makeStore(connection: PermissionConnection) {
  return createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\",
  });
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("permission flow", () => {
  it("surfaces a permission request and resolves it with the chosen option", async () => {
    const connection = new PermissionConnection();
    const store = makeStore(connection);
    await store.getState().init();

    const sending = store.getState().send("危险命令");
    await tick();

    expect(store.getState().permission).toMatchObject({
      title: "rm -rf temp",
      kind: "execute",
      details: expect.stringContaining("rm -rf temp"),
      description:
        "Command policy: shared state (rule: git push)\nsecond line",
      options: [
        { optionId: "allow_once", kind: "allow_once" },
        { optionId: "reject_once", kind: "reject_once" },
      ],
    });
    expect(store.getState().status).toBe("streaming");

    store.getState().answerPermission("allow_once");
    await sending;

    expect(connection.lastResponse).toEqual({
      outcome: { outcome: "selected", optionId: "allow_once" },
    });
    expect(store.getState().permission).toBeNull();
    expect(store.getState().status).toBe("ready");
  });

  it("cancels a pending permission when the turn is cancelled", async () => {
    const connection = new PermissionConnection();
    const store = makeStore(connection);
    await store.getState().init();

    const sending = store.getState().send("危险命令");
    await tick();
    expect(store.getState().permission).not.toBeNull();

    await store.getState().cancel();
    await sending;

    expect(connection.lastResponse).toEqual({
      outcome: { outcome: "cancelled" },
    });
    expect(store.getState().permission).toBeNull();
    expect(store.getState().status).toBe("ready");
  });

  it("keeps a permission from another session pending and surfaces it after switching", async () => {
    const connection = new PermissionConnection();
    const store = makeStore(connection);
    await store.getState().newSession();

    const pending = connection.emitPermission("s2", "delete two");
    await tick();

    expect(store.getState().permission).toBeNull();
    expect(store.getState().attention).toEqual([
      expect.objectContaining({
        sessionId: "s2",
        kind: "permission",
        title: "delete two",
      }),
    ]);

    await store.getState().openSession("s2");
    await tick();
    expect(store.getState().permission).toMatchObject({ title: "delete two" });

    store.getState().answerPermission("allow_once");
    await pending;

    expect(connection.responsesBySession.get("s2")).toEqual({
      outcome: { outcome: "selected", optionId: "allow_once" },
    });
    expect(
      store
        .getState()
        .attention.some(
          (item) => item.sessionId === "s2" && item.kind === "permission",
        ),
    ).toBe(false);
  });

  it("does not cancel a background permission when switching away", async () => {
    const connection = new PermissionConnection();
    const store = makeStore(connection);
    await store.getState().newSession();

    const pending = connection.emitPermission("s2", "delete two");
    await tick();

    await store.getState().openSession("s2");
    await store.getState().openSession("s1");
    await tick();

    expect(connection.responsesBySession.has("s2")).toBe(false);
    expect(store.getState().permission).toBeNull();
    expect(
      store
        .getState()
        .attention.some(
          (item) => item.sessionId === "s2" && item.kind === "permission",
        ),
    ).toBe(true);

    await store.getState().openSession("s2");
    store.getState().answerPermission("allow_once");
    await pending;
  });

  it("answers a background session's permission without switching to it", async () => {
    const connection = new PermissionConnection();
    const store = makeStore(connection);
    await store.getState().newSession();

    const pending = connection.emitPermission("s2", "delete two");
    await tick();

    expect(store.getState().currentId).toBe("s1");
    expect(
      store.getState().answerPermissionForSession("s2", "allow_once"),
    ).toBe(true);
    await pending;

    expect(connection.responsesBySession.get("s2")).toEqual({
      outcome: { outcome: "selected", optionId: "allow_once" },
    });
    expect(store.getState().currentId).toBe("s1");
    expect(store.getState().permission).toBeNull();
    expect(
      store
        .getState()
        .attention.some(
          (item) => item.sessionId === "s2" && item.kind === "permission",
        ),
    ).toBe(false);
  });

  it("reports when a session has no pending permission", async () => {
    const connection = new PermissionConnection();
    const store = makeStore(connection);
    await store.getState().newSession();

    expect(
      store.getState().answerPermissionForSession("s2", "allow_once"),
    ).toBe(false);
  });

  it("resolves only the current session's permission", async () => {    const connection = new PermissionConnection();
    const store = makeStore(connection);
    await store.getState().newSession();

    const first = connection.emitPermission("s1", "one");
    const second = connection.emitPermission("s2", "two");
    await tick();

    expect(store.getState().permission).toMatchObject({ title: "one" });

    store.getState().answerPermission("allow_once");
    await first;

    expect(connection.responsesBySession.get("s1")).toEqual({
      outcome: { outcome: "selected", optionId: "allow_once" },
    });
    expect(connection.responsesBySession.has("s2")).toBe(false);
    expect(store.getState().permission).toBeNull();

    await store.getState().openSession("s2");
    expect(store.getState().permission).toMatchObject({ title: "two" });
    store.getState().rejectPermission();
    await second;

    expect(connection.responsesBySession.get("s2")).toEqual({
      outcome: { outcome: "selected", optionId: "reject_once" },
    });
  });

  it("bubbles a delegated child session permission to the parent with the child name", async () => {
    const connection = new PermissionConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().newSession();
    store.setState({
      sessions: [
        { sessionId: "s1", cwd: "C:\\", title: "Parent" },
        { sessionId: "child1", cwd: "C:\\", title: "Child worker" },
      ],
      delegatedSessions: { child1: "Child worker" },
    });
    const pending = connection.emitPermission("child1", "rm -rf child-temp");
    await tick();
    const permission = store.getState().permission;
    expect(permission?.title).toBe("rm -rf child-temp");
    expect(permission?.childThreadName).toBe("Child worker");
    expect(permission?.sessionId).toBe("child1");
    store.getState().answerPermission("allow_once");
    await pending;
    expect(connection.responsesBySession.get("child1")).toEqual({
      outcome: { outcome: "selected", optionId: "allow_once" },
    });
  });
});
