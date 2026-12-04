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
  private permissionHandler:
    | ((request: RequestPermissionRequest) => Promise<RequestPermissionResponse>)
    | null = null;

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
});
