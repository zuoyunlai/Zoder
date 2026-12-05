import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PromptResponse,
  SessionNotification,
  SessionUpdate,
} from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import { createAppStore } from "./store";

class FakeConnection implements AcpConnection {
  loads = 0;
  failLoads = false;
  prompts = 0;
  lastPrompt: unknown = null;
  stopReason = "end_turn";
  archived: string[] = [];
  truncated: string[] = [];
  movedTo: string | null = null;
  recipeId: string | null = null;
  createdServers: unknown[] = [];
  private updateHandler = (_notification: SessionNotification) => {};
  private customHandler = (_params: unknown) => {};
  private replay: SessionUpdate[] = [
    {
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "历史问题" },
    },
    {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "历史回答" },
    },
  ];

  async initialize() {
    return { protocolVersion: 1 };
  }

  async listSessions() {
    return {
      sessions: [
        { sessionId: "s1", cwd: "C:\\", title: "One", updatedAt: "2026-12-03" },
        { sessionId: "s2", cwd: "C:\\", title: "Two", updatedAt: "2026-12-02" },
      ],
    } as never;
  }

  async newSession(_cwd?: string, mcpServers?: unknown[], recipeId?: string) {
    this.createdServers = mcpServers ?? [];
    this.recipeId = recipeId ?? null;
    return {
      sessionId: "s3",
      modes: {
        currentModeId: "auto",
        availableModes: [{ id: "auto", name: "auto" }],
      },
      configOptions: [],
    } as never;
  }

  async loadSession() {
    this.loads += 1;
    if (this.failLoads) throw new Error("load failed");
    for (const update of this.replay) {
      this.updateHandler({ sessionId: "s2", update });
    }
    return {} as never;
  }

  async prompt(_sessionId: string, prompt: unknown): Promise<PromptResponse> {
    this.prompts += 1;
    this.lastPrompt = prompt;
    return { stopReason: this.stopReason } as never;
  }

  async truncateLastUser(sessionId: string) {
    this.truncated.push(sessionId);
  }

  async cancel() {}
  async archiveSession(sessionId: string) {
    this.archived.push(sessionId);
  }
  async updateSessionWorkingDir(_sessionId: string, workingDir: string) {
    this.movedTo = workingDir;
  }
  async unarchiveSession() {}
  async setMode() {
    return {};
  }
  configChanges: Array<[string, string, string]> = [];
  async setConfigOption(sessionId: string, configId: string, value: string) {
    this.configChanges.push([sessionId, configId, value]);
    return { configOptions: [] };
  }

  onSessionUpdate(handler: (notification: SessionNotification) => void) {
    this.updateHandler = handler;
  }
  emitUpdate(sessionId: string, update: SessionUpdate) {
    this.updateHandler({ sessionId, update });
  }
  onCustomNotification(handler: (params: unknown) => void) {
    this.customHandler = handler;
  }
  emitCustom(params: unknown) {
    this.customHandler(params);
  }
  private permissionHandler:
    | ((request: unknown) => Promise<unknown>)
    | null = null;
  onPermissionRequest(handler: (request: unknown) => Promise<unknown>) {
    this.permissionHandler = handler;
  }
  requestPermission(request: unknown) {
    return this.permissionHandler?.(request);
  }
  private closedHandler = () => {};
  onClosed(handler: () => void) {
    this.closedHandler = handler;
  }
  emitClosed() {
    this.closedHandler();
  }
  close() {}
}

function makeStore(connection: FakeConnection = new FakeConnection()) {
  return createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\",
  });
}

function makeReconnectStore(first: FakeConnection, second: FakeConnection) {
  let calls = 0;
  return createAppStore(async () => (calls++ === 0 ? first : second), {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\",
  });
}

describe("app store sessions", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("loads the session list on init", async () => {
    const store = makeStore();

    await store.getState().init();

    expect(store.getState().status).toBe("ready");
    expect(store.getState().sessions).toHaveLength(2);
  });

  it("replays history when opening a session without duplicating it", async () => {
    const store = makeStore();
    await store.getState().init();

    await store.getState().openSession("s2");
    expect(store.getState().currentId).toBe("s2");
    expect(store.getState().items).toHaveLength(2);
    expect(store.getState().items[0]).toMatchObject({
      kind: "user",
      text: "历史问题",
    });
    expect(store.getState().items[1]).toMatchObject({
      kind: "assistant",
      text: "历史回答",
    });

    await store.getState().openSession("s2");
    expect(store.getState().items).toHaveLength(2);
  });

  it("moves a session to another working directory", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();

    await store.getState().moveSession("s2", "C:\\work\\two");

    expect(connection.movedTo).toBe("C:\\work\\two");
  });

  it("reports when the reply hit the output limit", async () => {
    const connection = new FakeConnection();
    connection.stopReason = "max_tokens";
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    await store.getState().send("hello");

    expect(store.getState().notice).toBe(
      "已达到输出上限，回复可能不完整",
    );
  });

  it("truncates the stored prompt before regenerating", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    await store.getState().regenerate();

    expect(connection.truncated).toEqual(["s2"]);
    expect(connection.prompts).toBe(1);
  });

  it("ignores notifications from sessions that are not visible", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");
    const before = store.getState().items.length;

    connection.emitUpdate("s2", {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "别的会话" },
    });
    expect(store.getState().items).toHaveLength(before);

    connection.emitUpdate("s1", {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "当前会话" },
    });
    expect(store.getState().items.at(-1)).toMatchObject({
      kind: "assistant",
      text: "当前会话",
    });
  });

  it("cancels permission requests for sessions that are not visible", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    const response = await connection.requestPermission({
      sessionId: "s2",
      toolCall: { toolCallId: "t1", title: "写文件" },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });

    expect(response).toEqual({ outcome: { outcome: "cancelled" } });
    expect(store.getState().permission).toBeNull();
  });

  it("shows permission requests for the visible session", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const pending = connection.requestPermission({
      sessionId: "s2",
      toolCall: { toolCallId: "t1", title: "写文件", kind: "edit" },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });
    expect(store.getState().permission?.title).toBe("写文件");

    store.getState().rejectPermission();
    await expect(pending).resolves.toEqual({
      outcome: { outcome: "cancelled" },
    });
  });

  it("loads a session with its own working directory", async () => {
    class CwdConnection extends FakeConnection {
      async listSessions() {
        return {
          sessions: [{ sessionId: "s1", cwd: "D:\\proj", title: "One" }],
        } as never;
      }
    }
    const connection = new CwdConnection();
    const store = makeStore(connection);
    await store.getState().init();
    const loadSpy = vi.spyOn(connection, "loadSession");

    await store.getState().openSession("s1");

    expect(loadSpy).toHaveBeenCalledWith(
      "s1",
      "D:\\proj",
      expect.anything(),
    );
  });

  it("restores the last session for the workspace", async () => {
    localStorage.clear();
    localStorage.setItem(
      "zoder.lastSessions",
      JSON.stringify({ "C:\\": "s2" }),
    );
    const store = makeStore();

    await store.getState().init();

    expect(store.getState().currentId).toBe("s2");
    expect(store.getState().items).toHaveLength(2);
    localStorage.clear();
  });

  it("ignores a saved session that no longer exists", async () => {
    localStorage.clear();
    localStorage.setItem(
      "zoder.lastSessions",
      JSON.stringify({ "C:\\": "gone" }),
    );
    const store = makeStore();

    await store.getState().init();

    expect(store.getState().currentId).toBeNull();
    localStorage.clear();
  });

  it("remembers the opened session and forgets it when archived", async () => {
    localStorage.clear();
    const store = makeStore();
    await store.getState().init();

    await store.getState().openSession("s2");
    const saved = JSON.parse(
      localStorage.getItem("zoder.lastSessions") ?? "{}",
    );
    expect(saved["C:\\"]).toBe("s2");

    await store.getState().archiveSession("s2");
    const cleared = JSON.parse(
      localStorage.getItem("zoder.lastSessions") ?? "{}",
    );
    expect(cleared["C:\\"]).toBeUndefined();
    localStorage.clear();
  });

  it("archives the current session and clears it from view", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    await store.getState().archiveSession("s2");

    expect(connection.archived).toEqual(["s2"]);
    expect(store.getState().currentId).toBeNull();
    expect(store.getState().items).toHaveLength(0);
  });

  it("sends attachments as content blocks and keeps them on the message", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    await store.getState().send("看看这张图", [
      {
        id: "a1",
        name: "shot.png",
        mimeType: "image/png",
        kind: "image",
        size: 3,
        dataUrl: "data:image/png;base64,AAAA",
      },
    ]);

    expect(connection.lastPrompt).toEqual([
      { type: "text", text: "看看这张图" },
      {
        type: "image",
        data: "AAAA",
        mimeType: "image/png",
        uri: "zoder://attachment/shot.png",
      },
    ]);
    expect(store.getState().items.at(-1)).toMatchObject({
      kind: "user",
      attachments: [{ name: "shot.png", kind: "image" }],
    });
  });

  it("sets the reasoning effort through a config option", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    await store.getState().setThinkingEffort("high");

    expect(connection.configChanges).toContainEqual([
      "s2",
      "thinking_effort",
      "high",
    ]);
  });

  it("regenerates the last answer without duplicating the question", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    await store.getState().regenerate();

    expect(connection.prompts).toBe(1);
    expect(store.getState().items).toHaveLength(1);
    expect(store.getState().items[0]).toMatchObject({
      kind: "user",
      text: "历史问题",
    });
  });

  it("reloads the current session on reconnect so pending approvals are replayed", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");
    expect(connection.loads).toBe(1);

    await store.getState().init();

    expect(connection.loads).toBe(2);
    expect(store.getState().currentId).toBe("s2");
    expect(store.getState().items).toHaveLength(2);
    expect(store.getState().status).toBe("ready");
  });

  it("starts a new session from a recipe id", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();

    await store.getState().newSession("code-review");

    expect(connection.recipeId).toBe("code-review");
  });

  it("passes configured MCP servers to new sessions", async () => {
    localStorage.setItem(
      "zoder.mcpServers",
      JSON.stringify([
        { name: "fs", command: "npx", args: ["-y", "server"], env: { A: "1" } },
      ]),
    );
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();

    await store.getState().newSession();

    expect(connection.createdServers).toEqual([
      {
        name: "fs",
        command: "npx",
        args: ["-y", "server"],
        env: [{ name: "A", value: "1" }],
      },
    ]);
    localStorage.clear();
  });

  it("shows goose status notices such as compaction", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();

    connection.emitCustom({
      sessionId: "s2",
      update: {
        sessionUpdate: "status_message",
        status: {
          type: "notice",
          message: "Context compacted — earlier messages archived",
        },
      },
    });

    expect(store.getState().notice).toBe(
      "Context compacted — earlier messages archived",
    );
  });

  it("creates a new session and makes it current", async () => {
    const store = makeStore();
    await store.getState().init();

    await store.getState().newSession();

    expect(store.getState().currentId).toBe("s3");
    expect(store.getState().items).toHaveLength(0);
  });
});

describe("app store reconnection", () => {
  it("reconnects automatically and reloads the current session", async () => {
    vi.useFakeTimers();
    const first = new FakeConnection();
    const second = new FakeConnection();
    const store = makeReconnectStore(first, second);

    await store.getState().init();
    await store.getState().openSession("s2");
    expect(store.getState().currentId).toBe("s2");

    first.emitClosed();
    expect(store.getState().status).toBe("connecting");

    await vi.advanceTimersByTimeAsync(1100);

    expect(store.getState().status).toBe("ready");
    expect(second.loads).toBe(1);
    expect(store.getState().currentId).toBe("s2");
    expect(store.getState().items).toHaveLength(2);
    vi.useRealTimers();
  });

  it("keeps a prompt sent while a reconnect is pending", async () => {
    vi.useFakeTimers();
    const first = new FakeConnection();
    const second = new FakeConnection();
    const store = makeReconnectStore(first, second);
    await store.getState().init();
    first.emitClosed();
    expect(store.getState().status).toBe("connecting");

    const sending = store.getState().send("hello while reconnecting");
    await vi.advanceTimersByTimeAsync(0);
    await sending;

    expect(second.prompts).toBe(1);
    expect(
      store
        .getState()
        .items.some((item) => item.kind === "user" && item.text.includes("hello")),
    ).toBe(true);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(
      store
        .getState()
        .items.some((item) => item.kind === "user" && item.text.includes("hello")),
    ).toBe(true);
    vi.useRealTimers();
  });

  it("keeps the backend alive when only the session reload fails", async () => {
    vi.useFakeTimers();
    const first = new FakeConnection();
    const second = new FakeConnection();
    second.failLoads = true;
    const store = makeReconnectStore(first, second);

    await store.getState().init();
    await store.getState().openSession("s2");

    first.emitClosed();
    expect(store.getState().status).toBe("connecting");

    await vi.advanceTimersByTimeAsync(1100);

    expect(store.getState().status).toBe("ready");
    expect(store.getState().error).toBe("load failed");

    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.getState().status).toBe("ready");
    vi.useRealTimers();
  });

  it("gives up after repeated connection failures", async () => {
    vi.useFakeTimers();
    class FailingInitConnection extends FakeConnection {
      async initialize(): Promise<never> {
        throw new Error("init failed");
      }
    }
    const first = new FakeConnection();
    const failing = new FailingInitConnection();
    const store = makeReconnectStore(first, failing);

    await store.getState().init();
    first.emitClosed();

    await vi.advanceTimersByTimeAsync(120_000);

    expect(store.getState().status).toBe("error");
    expect(store.getState().error).toBe("连接已断开，请重连");
    vi.useRealTimers();
  });
});
