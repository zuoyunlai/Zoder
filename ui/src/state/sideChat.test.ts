import { beforeEach, describe, expect, it } from "vitest";
import type {
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
  SessionUpdate,
} from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import { createAppStore } from "./store";

class SideChatConnection implements AcpConnection {
  forked: string[] = [];
  deleted: string[] = [];
  modes: Array<{ sessionId: string; modeId: string }> = [];
  prompts: Array<{ sessionId: string; text: string }> = [];
  private updateHandler = (_notification: SessionNotification) => {};
  permissionHandler:
    | ((request: RequestPermissionRequest) => Promise<RequestPermissionResponse>)
    | null = null;

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return {
      sessions: [
        { sessionId: "s1", cwd: "C:\\", title: "主会话" },
        { sessionId: "side1", cwd: "C:\\", title: "副本" },
      ],
    } as never;
  }
  async newSession() {
    return { sessionId: "s1" } as never;
  }
  async loadSession() {
    return {} as never;
  }
  async forkSession(sessionId: string) {
    this.forked.push(sessionId);
    return { sessionId: "side1" } as never;
  }
  async prompt(sessionId: string, content: unknown): Promise<PromptResponse> {
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? (content as Array<{ text?: string }>)
              .map((block) => block.text ?? "")
              .join("")
          : "";
    this.prompts.push({ sessionId, text });
    this.emit(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "侧边回答" },
    });
    return { stopReason: "end_turn" } as PromptResponse;
  }
  async cancel() {}
  async setMode(sessionId: string, modeId: string) {
    this.modes.push({ sessionId, modeId });
    return {};
  }
  async setConfigOption() {
    return { configOptions: [] };
  }
  async deleteSession(sessionId: string) {
    this.deleted.push(sessionId);
    return {};
  }
  onSessionUpdate(handler: (notification: SessionNotification) => void) {
    this.updateHandler = handler;
  }
  onPermissionRequest(
    handler: (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>,
  ) {
    this.permissionHandler = handler;
  }
  onClosed(_handler: () => void) {}
  close() {}

  emit(sessionId: string, update: SessionUpdate) {
    this.updateHandler({ sessionId, update });
  }
}

function makeStore(connection: SideChatConnection) {
  return createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\",
  });
}

async function readyStore(connection: SideChatConnection) {
  const store = makeStore(connection);
  await store.getState().init();
  await store.getState().newSession();
  return store;
}

describe("side chat", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("forks the current session and hides the fork from the list", async () => {
    const connection = new SideChatConnection();
    const store = await readyStore(connection);

    await store.getState().openSideChat();

    const side = store.getState().sideChat;
    expect(connection.forked).toEqual(["s1"]);
    expect(side).toMatchObject({
      sessionId: "side1",
      status: "ready",
      items: [],
    });
    expect(connection.modes).toEqual([
      { sessionId: "side1", modeId: "approve" },
    ]);
    expect(
      store.getState().sessions.map((session) => session.sessionId),
    ).toEqual(["s1"]);
    expect(window.localStorage.getItem("zoder.sideChat.session")).toBe("side1");
  });

  it("routes side updates into the side transcript only", async () => {
    const connection = new SideChatConnection();
    const store = await readyStore(connection);
    await store.getState().openSideChat();

    await store.getState().sendSideMessage("为什么会这样？");

    const side = store.getState().sideChat;
    expect(connection.prompts).toEqual([
      { sessionId: "side1", text: "为什么会这样？" },
    ]);
    expect(side?.items[0]).toMatchObject({
      kind: "user",
      text: "为什么会这样？",
    });
    expect(side?.items[1]).toMatchObject({ kind: "assistant" });
    expect(side?.status).toBe("ready");
    expect(store.getState().items).toEqual([]);
  });

  it("surfaces side permissions in the side panel", async () => {
    const connection = new SideChatConnection();
    const store = await readyStore(connection);
    await store.getState().openSideChat();

    const pending = connection.permissionHandler!({
      sessionId: "side1",
      options: [
        { optionId: "allow_once", name: "允许一次", kind: "allow_once" },
        { optionId: "reject_once", name: "拒绝", kind: "reject_once" },
      ],
      toolCall: { title: "shell" },
    } as unknown as RequestPermissionRequest);

    expect(store.getState().sideChat?.permission).toMatchObject({
      title: "shell",
    });
    store.getState().answerSidePermission("allow_once");
    await expect(pending).resolves.toMatchObject({
      outcome: { outcome: "selected", optionId: "allow_once" },
    });
    expect(store.getState().sideChat?.permission).toBeNull();
  });

  it("deletes the fork when the side chat closes", async () => {
    const connection = new SideChatConnection();
    const store = await readyStore(connection);
    await store.getState().openSideChat();

    await store.getState().closeSideChat();

    expect(store.getState().sideChat).toBeNull();
    expect(connection.deleted).toEqual(["side1"]);
    expect(window.localStorage.getItem("zoder.sideChat.session")).toBeNull();
  });

  it("drops the side chat when the main session switches", async () => {
    const connection = new SideChatConnection();
    const store = await readyStore(connection);
    await store.getState().openSideChat();

    await store.getState().newSession();

    expect(store.getState().sideChat).toBeNull();
    expect(connection.deleted).toEqual(["side1"]);
  });
});
