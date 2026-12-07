import { describe, expect, it } from "vitest";
import type {
  PromptResponse,
  SessionNotification,
  SessionUpdate,
} from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import { transcriptText } from "../acp/transcript";
import { createAppStore } from "./store";

class StreamingConnection implements AcpConnection {
  disconnect = false;
  private updateHandler = (_notification: SessionNotification) => {};
  private closedHandler = () => {};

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
    this.emit({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "你" },
    });
    this.emit({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      title: "shell",
      status: "pending",
    });
    this.emit({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: "completed",
      content: [
        { type: "content", content: { type: "text", text: "ok" } },
      ],
    });
    this.emit({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "好" },
    });

    if (this.disconnect) {
      this.closedHandler();
      return new Promise<PromptResponse>(() => {});
    }
    return { stopReason: "end_turn" } as PromptResponse;
  }

  async cancel() {}
  async setMode() {
    return {};
  }
  async setConfigOption() {
    return { configOptions: [] };
  }
  onSessionUpdate(handler: (notification: SessionNotification) => void) {
    this.updateHandler = handler;
  }
  onPermissionRequest() {}
  onClosed(handler: () => void) {
    this.closedHandler = handler;
  }
  close() {}

  private emit(update: SessionUpdate) {
    this.updateHandler({ sessionId: "s1", update });
  }
}

function makeStore(connection: StreamingConnection) {
  return createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\",
  });
}

describe("streaming chat", () => {
  it("streams text, tool updates and returns to ready", async () => {
    const store = makeStore(new StreamingConnection());
    await store.getState().init();

    await store.getState().send("问题");

    const items = store.getState().items;
    expect(items[0]).toMatchObject({ kind: "user", text: "问题" });
    expect(items[1]).toMatchObject({ kind: "assistant" });
    expect(transcriptText(items[1])).toBe("你好");
    expect(
      items.find((item) => item.kind === "tool"),
    ).toMatchObject({
      kind: "tool",
      toolCallId: "t1",
      status: "completed",
      output: "ok",
    });
    expect(store.getState().status).toBe("ready");
  });

  it("ends streaming with an error item when the socket closes", async () => {
    const connection = new StreamingConnection();
    connection.disconnect = true;
    const store = makeStore(connection);
    await store.getState().init();

    await store.getState().send("问题");

    expect(store.getState().status).toBe("connecting");
    expect(store.getState().items.at(-1)).toMatchObject({
      kind: "error",
      text: "连接已断开，正在重连…",
    });
  });

  it("creates a fresh connection when init runs after a disconnect", async () => {
    const first = new StreamingConnection();
    first.disconnect = true;
    const second = new StreamingConnection();
    let calls = 0;
    const store = createAppStore(
      async () => {
        calls += 1;
        return calls === 1 ? first : second;
      },
      { acpUrl: "ws://127.0.0.1:1/acp", token: "token", cwd: "C:\\" },
    );

    await store.getState().init();
    await store.getState().send("问题");
    expect(store.getState().status).toBe("connecting");

    await store.getState().init();

    expect(calls).toBe(2);
    expect(store.getState().status).toBe("ready");
  });
});
