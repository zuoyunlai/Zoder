import { beforeEach, describe, expect, it, vi } from "vitest";
import { connectAcp } from "./connection";
import {
  setPromptLanguage,
  setToolCallTitlesEnabled,
} from "../preferences";
import { setLanguage } from "../i18n";
import { promptLanguageInstruction } from "../promptLanguage";

type Frame = {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: any;
  result?: any;
};

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];

  url: string;
  protocols: string[] | undefined;
  sent: string[] = [];
  readyState = 0;
  private listeners = new Map<string, Set<(event: any) => void>>();

  constructor(url: string, protocols?: string[], autoOpen = true) {
    this.url = url;
    this.protocols = protocols;
    FakeWebSocket.instances.push(this);
    if (autoOpen) {
      queueMicrotask(() => {
        this.readyState = 1;
        this.emit("open", {});
      });
    }
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close", {});
  }

  addEventListener(type: string, listener: (event: any) => void) {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  emit(type: string, event: any) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  lastFrame(): Frame {
    return JSON.parse(this.sent[this.sent.length - 1]);
  }

  respond(frame: Frame, result: any) {
    this.emit("message", {
      data: JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }),
    });
  }

  request(id: number, method: string, params: any) {
    this.emit("message", {
      data: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
  }
}

async function connect() {
  const connection = await connectAcp({
    acpUrl: "ws://127.0.0.1:3284/acp",
    token: "s3cret",
    WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
  });
  const socket = FakeWebSocket.instances[0];
  return { connection, socket };
}

async function connectWithHandshake(agentCapabilities: unknown) {
  const { connection, socket } = await connect();
  const pending = connection.initialize();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const frame = socket.lastFrame();
  socket.respond(frame, {
    protocolVersion: 1,
    agentCapabilities,
    agentInfo: { name: "test", version: "1.0.0" },
    authMethods: [],
  });
  await pending;
  return { connection, socket };
}

const nextFrame = (socket: FakeWebSocket, method?: string) => {
  const frame = socket.lastFrame();
  if (method) expect(frame.method).toBe(method);
  return frame;
};

describe("connectAcp", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
  });

  it("connects with the token in the query string", async () => {
    const { socket } = await connect();

    expect(socket.url).toBe("ws://127.0.0.1:3284/acp?token=s3cret");
  });

  it("sends the desktop ticket as a subprotocol instead of a query token", async () => {
    await connectAcp({
      acpUrl: "ws://127.0.0.1:3284/acp#ticket-auth",
      token: "ticket-123",
      WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
    });
    const socket = FakeWebSocket.instances[0];

    expect(socket.url).toBe("ws://127.0.0.1:3284/acp");
    expect(socket.protocols).toEqual(["zoder-ticket.ticket-123"]);
  });

  it("reports the bundled app version in clientInfo", async () => {
    const { connection, socket } = await connect();

    const pending = connection.initialize();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.params.clientInfo).toEqual({
      name: "Zoder",
      version: __APP_VERSION__,
    });

    socket.respond(frame, {
      protocolVersion: 1,
      agentCapabilities: {},
      agentInfo: { name: "goose", version: "1.61.1" },
      authMethods: [],
    });
    await pending;
  });

  it("rejects instead of hanging when the socket closes before opening", async () => {
    class ClosingWebSocket extends FakeWebSocket {
      constructor(url: string, protocols?: string[]) {
        super(url, protocols, false);
        queueMicrotask(() => this.close());
      }
    }

    await expect(
      connectAcp({
        acpUrl: "ws://127.0.0.1:3284/acp",
        token: "s3cret",
        WebSocketImpl: ClosingWebSocket as unknown as typeof WebSocket,
        retryDelayMs: 1,
        connectTimeoutMs: 50,
      }),
    ).rejects.toThrow(/closed|websocket/i);
  });

  it("rejects instead of hanging when the handshake never completes", async () => {
    class SilentWebSocket extends FakeWebSocket {
      constructor(url: string, protocols?: string[]) {
        super(url, protocols, false);
      }
    }

    await expect(
      connectAcp({
        acpUrl: "ws://127.0.0.1:3284/acp",
        token: "s3cret",
        WebSocketImpl: SilentWebSocket as unknown as typeof WebSocket,
        retryDelayMs: 1,
        connectTimeoutMs: 20,
      }),
    ).rejects.toThrow(/timeout|websocket/i);
  });

  it("sends initialize with protocol version 1", async () => {
    const { connection, socket } = await connect();

    const pending = connection.initialize();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("initialize");
    expect(frame.params.protocolVersion).toBe(1);
    expect(frame.params.clientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      elicitation: { form: {} },
      _meta: {
        goose: {
          customNotifications: true,
          toolCallLabelEnrichment: true,
          toolCallLabelLanguage: "zh",
        },
      },
    });

    socket.respond(frame, {
      protocolVersion: 1,
      agentCapabilities: {},
      agentInfo: { name: "goose", version: "1.61.1" },
      authMethods: [],
    });

    await expect(pending).resolves.toMatchObject({
      protocolVersion: 1,
      agentInfo: { name: "goose", version: "1.61.1" },
      agentCapabilities: {},
      authMethods: [],
    });
  });

  it("sends the UI language for generated tool labels", async () => {
    setLanguage("en");
    try {
      const { connection, socket } = await connect();

      const pending = connection.initialize();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const frame = socket.lastFrame();

      expect(
        frame.params.clientCapabilities._meta.goose.toolCallLabelLanguage,
      ).toBe("en");

      socket.respond(frame, {
        protocolVersion: 1,
        agentCapabilities: {},
        agentInfo: { name: "goose", version: "1.61.1" },
        authMethods: [],
      });
      await expect(pending).resolves.toMatchObject({ protocolVersion: 1 });
    } finally {
      setLanguage("zh");
    }
  });

  it("can disable model-generated tool titles", async () => {
    setToolCallTitlesEnabled(false);
    try {
      const { connection, socket } = await connect();

      const pending = connection.initialize();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const frame = socket.lastFrame();

      expect(
        frame.params.clientCapabilities._meta.goose.toolCallLabelEnrichment,
      ).toBe(false);

      socket.respond(frame, {
        protocolVersion: 1,
        agentCapabilities: {},
        agentInfo: { name: "goose", version: "1.61.1" },
        authMethods: [],
      });
      await expect(pending).resolves.toMatchObject({ protocolVersion: 1 });
    } finally {
      setToolCallTitlesEnabled(true);
    }
  });

  it("routes goose custom session notifications", async () => {
    const { connection, socket } = await connect();
    const received: unknown[] = [];
    connection.onCustomNotification?.((params) => received.push(params));

    socket.emit("message", {
      data: JSON.stringify({
        jsonrpc: "2.0",
        method: "_goose/unstable/session/update",
        params: {
          sessionId: "s1",
          update: {
            sessionUpdate: "status_message",
            status: { type: "notice", message: "Context compacted" },
          },
        },
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      update: { sessionUpdate: "status_message" },
    });
  });

  it("sends session/prompt with a text content block", async () => {
    const { connection, socket } = await connect();

    const pending = connection.prompt("session-1", "你好");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("session/prompt");
    expect(frame.params).toEqual({
      sessionId: "session-1",
      prompt: [{ type: "text", text: "你好" }],
    });

    socket.respond(frame, { stopReason: "end_turn" });
    await pending;
  });

  it("sends image blocks alongside text prompts", async () => {
    const { connection, socket } = await connect();

    const pending = connection.prompt("session-1", [
      { type: "text", text: "看看这张图" },
      {
        type: "image",
        data: "AAAA",
        mimeType: "image/png",
        uri: "zoder://attachment/shot.png",
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.params.prompt).toEqual([
      { type: "text", text: "看看这张图" },
      {
        type: "image",
        data: "AAAA",
        mimeType: "image/png",
        uri: "zoder://attachment/shot.png",
      },
    ]);

    socket.respond(frame, { stopReason: "end_turn" });
    await pending;
  });

  it("creates a schedule with a recipe and cron", async () => {
    const { connection, socket } = await connect();

    const pending = connection.createSchedule?.({
      id: "每日巡检",
      prompt: "检查构建",
      cron: "0 9 * * *",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("_goose/unstable/schedules/create");
    expect(frame.params).toEqual({
      id: "每日巡检",
      cron: "0 9 * * *",
      recipe: {
        version: "1.0.0",
        title: "每日巡检",
        description: "由 Zoder 创建的定时任务",
        prompt: "检查构建",
      },
    });

    socket.respond(frame, {
      job: {
        id: "每日巡检",
        source: "每日巡检.yaml",
        cron: "0 9 * * *",
        currentlyRunning: false,
        paused: false,
      },
    });
    await expect(pending).resolves.toMatchObject({ id: "每日巡检" });
  });

  it("saves a recipe and keeps its id for updates", async () => {
    const { connection, socket } = await connect();

    const recipe = {
      version: "1.0.0",
      title: "审查",
      description: "说明",
      prompt: "检查改动",
      activities: ["开始"],
      parameters: [
        {
          key: "path",
          input_type: "string" as const,
          requirement: "required" as const,
          description: "路径",
        },
      ],
      settings: { goose_provider: "rustcode-deepseek" },
    };
    const pending = connection.saveRecipe?.(recipe, "code-review");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("_goose/unstable/recipes/save");
    expect(frame.params).toEqual({
      recipe,
      id: "code-review",
    });

    socket.respond(frame, {
      id: "code-review",
      file_name: "code-review.yaml",
      file_path: "C:\\recipes\\code-review.yaml",
    });
    await expect(pending).resolves.toEqual({ id: "code-review" });
  });

  it("toggles an extension by its config key", async () => {
    const { connection, socket } = await connect();

    const pending = connection.setExtensionEnabled?.("developer", false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe(
      "_goose/unstable/config/extensions/set-enabled",
    );
    expect(frame.params).toEqual({
      configKey: "developer",
      enabled: false,
    });

    socket.respond(frame, {});
    await pending;
  });

  it("creates a project skill source", async () => {
    const { connection, socket } = await connect();

    const pending = connection.createSkill?.(
      {
        name: "审查",
        description: "说明",
        content: "步骤",
        global: false,
      },
      "G:\\work",
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("_goose/unstable/sources/create");
    expect(frame.params).toEqual({
      type: "skill",
      name: "审查",
      description: "说明",
      content: "步骤",
      target: { scope: "projectDir", projectDir: "G:\\work" },
    });

    socket.respond(frame, {
      source: {
        type: "skill",
        name: "审查",
        path: "G:\\work\\.agents\\skills\\review",
        global: false,
        writable: true,
      },
    });
    await expect(pending).resolves.toMatchObject({ writable: true });
  });

  it("adds an available extension when enabled", async () => {
    const { connection, socket } = await connect();

    const extension = {
      type: "platform" as const,
      name: "todo",
      display_name: "Todo",
      bundled: true,
    };
    const pending = connection.addExtension?.(extension, true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("_goose/unstable/config/extensions/add");
    expect(frame.params).toEqual({ extension, enabled: true });

    socket.respond(frame, {});
    await pending;
  });

  it("parses recipe content and decodes deeplinks", async () => {
    const { connection, socket } = await connect();

    const parsed = connection.parseRecipe?.("title: imported");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const parseFrame = socket.lastFrame();

    expect(parseFrame.method).toBe("_goose/unstable/recipes/parse");
    expect(parseFrame.params).toEqual({ content: "title: imported" });
    socket.respond(parseFrame, {
      recipe: {
        version: "1.0.0",
        title: "imported",
        description: "",
      },
    });
    await expect(parsed).resolves.toMatchObject({ title: "imported" });

    const decoded = connection.decodeRecipe?.("goose://recipe?config=abc");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const decodeFrame = socket.lastFrame();

    expect(decodeFrame.method).toBe("_goose/unstable/recipes/decode");
    expect(decodeFrame.params).toEqual({
      deeplink: "goose://recipe?config=abc",
    });
    socket.respond(decodeFrame, {
      recipe: {
        version: "1.0.0",
        title: "linked",
        description: "",
      },
    });
    await expect(decoded).resolves.toMatchObject({ title: "linked" });
  });

  it("imports and exports goose apps", async () => {
    const { connection, socket } = await connect();

    const imported = connection.importApp?.("<html>app</html>");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const importFrame = socket.lastFrame();

    expect(importFrame.method).toBe("_goose/unstable/apps/import");
    expect(importFrame.params).toEqual({ html: "<html>app</html>" });
    socket.respond(importFrame, { name: "Notes", message: "ok" });
    await expect(imported).resolves.toEqual({ name: "Notes", message: "ok" });

    const exported = connection.exportApp?.("Notes");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const exportFrame = socket.lastFrame();

    expect(exportFrame.method).toBe("_goose/unstable/apps/export");
    expect(exportFrame.params).toEqual({ name: "Notes" });
    socket.respond(exportFrame, { html: "<html>exported</html>" });
    await expect(exported).resolves.toBe("<html>exported</html>");
  });

  it("lists slash commands for a workspace", async () => {
    const { connection, socket } = await connect();

    const pending = connection.listSlashCommands?.("C:\\work", "s1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("_goose/unstable/slash-commands/list");
    expect(frame.params).toEqual({ cwd: "C:\\work", sessionId: "s1" });

    socket.respond(frame, {
      availableCommands: [
        { name: "review", description: "Review", input: { hint: "文本" } },
        { name: "compact", description: "Compact" },
      ],
    });
    await expect(pending).resolves.toEqual([
      { name: "review", description: "Review", inputHint: "文本" },
      { name: "compact", description: "Compact", inputHint: null },
    ]);
  });

  it("searches sessions through the list meta query", async () => {
    const { connection, socket } = await connect();

    const pending = connection.searchSessions?.("部署");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("session/list");
    expect(frame.params).toEqual({ _meta: { query: "部署" } });

    socket.respond(frame, {
      sessions: [{ sessionId: "s1", cwd: "C:\\work", title: "部署记录" }],
    });
    await expect(pending).resolves.toMatchObject({
      sessions: [expect.objectContaining({ sessionId: "s1" })],
    });
  });

  it("encodes recipes and lists schedule runs", async () => {
    const { connection, socket } = await connect();

    const recipe = {
      version: "1.0.0",
      title: "审查",
      description: "说明",
    };
    const encoded = connection.encodeRecipe?.(recipe);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const encodeFrame = socket.lastFrame();

    expect(encodeFrame.method).toBe("_goose/unstable/recipes/encode");
    expect(encodeFrame.params).toEqual({ recipe });
    socket.respond(encodeFrame, { deeplink: "goose://recipe?config=abc" });
    await expect(encoded).resolves.toBe("goose://recipe?config=abc");

    const runs = connection.listScheduleSessions?.("job", 5);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const runsFrame = socket.lastFrame();

    expect(runsFrame.method).toBe("_goose/unstable/schedules/sessions/list");
    expect(runsFrame.params).toEqual({ scheduleId: "job", limit: 5 });
    socket.respond(runsFrame, {
      sessions: [{ sessionId: "run-1", cwd: "C:\\work" }],
    });
    await expect(runs).resolves.toMatchObject({
      sessions: [expect.objectContaining({ sessionId: "run-1" })],
    });
  });

  it("exports a skill as JSON", async () => {
    const { connection, socket } = await connect();

    const pending = connection.exportSkill?.({
      type: "skill",
      name: "review",
      description: "",
      content: "",
      path: "C:\\skills\\review",
      global: true,
      writable: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("_goose/unstable/sources/export");
    expect(frame.params).toEqual({
      type: "skill",
      path: "C:\\skills\\review",
    });
    socket.respond(frame, {
      json: '{"name":"review"}',
      filename: "review.json",
    });
    await expect(pending).resolves.toEqual({
      json: '{"name":"review"}',
      filename: "review.json",
    });
  });

  it("moves a session to another working directory", async () => {
    const { connection, socket } = await connect();

    const pending = connection.updateSessionWorkingDir?.(
      "s1",
      "C:\\work\\two",
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("_goose/unstable/session/working-dir/update");
    expect(frame.params).toEqual({
      sessionId: "s1",
      workingDir: "C:\\work\\two",
    });
    socket.respond(frame, {});
    await pending;
  });

  it("starts a session from a recipe id", async () => {
    const { connection, socket } = await connect();

    const pending = connection.newSession("C:\\work", [], "code-review");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("session/new");
    expect(frame.params).toEqual({
      cwd: "C:\\work",
      mcpServers: [],
      _meta: { recipeId: "code-review" },
    });

    socket.respond(frame, { sessionId: "s1" });
    await expect(pending).resolves.toMatchObject({ sessionId: "s1" });
  });

  it("carries the preallocated Zoder thread id in session/new metadata", async () => {
    const { connection, socket } = await connect();

    const pending = connection.newSession(
      "C:\\work",
      [],
      "code-review",
      "t-thread-1",
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("session/new");
    expect(frame.params).toEqual({
      cwd: "C:\\work",
      mcpServers: [],
      _meta: {
        recipeId: "code-review",
        zoder: { threadId: "t-thread-1" },
      },
    });

    socket.respond(frame, { sessionId: "s1" });
    await expect(pending).resolves.toMatchObject({ sessionId: "s1" });
  });

  it("appends the prompt language instruction for goose sessions", async () => {
    setPromptLanguage("zh");
    try {
      const { connection, socket } = await connectWithHandshake({
        _meta: { goose: {} },
      });

      const pending = connection.newSession("C:\\work");
      await new Promise((resolve) => setTimeout(resolve, 0));
      const sessionFrame = nextFrame(socket, "session/new");
      expect(sessionFrame.params.systemPrompt).toBeUndefined();

      socket.respond(sessionFrame, { sessionId: "s-lang" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const promptFrame = nextFrame(
        socket,
        "_goose/unstable/session/system-prompt/set",
      );
      expect(promptFrame.params).toEqual({
        sessionId: "s-lang",
        mode: "append",
        key: "zoder-language",
        text: promptLanguageInstruction("zh", "zh"),
      });

      socket.respond(promptFrame, {});
      await expect(pending).resolves.toMatchObject({ sessionId: "s-lang" });
    } finally {
      setPromptLanguage("off");
    }
  });

  it("passes the standard systemPrompt on session/new when advertised", async () => {
    setPromptLanguage("ui");
    try {
      const { connection, socket } = await connectWithHandshake({
        sessionCapabilities: { systemPrompt: {} },
      });

      const pending = connection.newSession("C:\\work");
      await new Promise((resolve) => setTimeout(resolve, 0));
      const frame = nextFrame(socket, "session/new");
      expect(frame.params.systemPrompt).toEqual({
        mode: "append",
        content: [
          { type: "text", text: promptLanguageInstruction("ui", "zh") },
        ],
      });

      socket.respond(frame, { sessionId: "s-std" });
      await expect(pending).resolves.toMatchObject({ sessionId: "s-std" });
    } finally {
      setPromptLanguage("off");
    }
  });

  it("does not send a language instruction when the preference is off", async () => {
    setPromptLanguage("off");
    const { connection, socket } = await connectWithHandshake({
      _meta: { goose: {} },
    });

    const pending = connection.newSession("C:\\work");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = nextFrame(socket, "session/new");
    expect(frame.params.systemPrompt).toBeUndefined();
    socket.respond(frame, { sessionId: "s-off" });
    await expect(pending).resolves.toMatchObject({ sessionId: "s-off" });
    expect(socket.sent).toHaveLength(2);
  });

  it("clears the goose language instruction on load when the preference is off", async () => {
    setPromptLanguage("off");
    const { connection, socket } = await connectWithHandshake({
      _meta: { goose: {} },
    });

    const pending = connection.loadSession("s1", "C:\\work");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const loadFrame = nextFrame(socket, "session/load");
    socket.respond(loadFrame, {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    const promptFrame = nextFrame(
      socket,
      "_goose/unstable/session/system-prompt/set",
    );
    expect(promptFrame.params).toEqual({
      sessionId: "s1",
      mode: "append",
      key: "zoder-language",
      text: "",
    });
    socket.respond(promptFrame, {});
    await pending;
  });

  it("redacts secrets from exported sessions", async () => {
    const { connection, socket } = await connect();

    const pending = connection.exportSession?.("s1", "markdown");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("_goose/unstable/session/export");
    socket.respond(frame, {
      data: "token ghp_1234567890abcdefghijklmnopqrstuvwxyz",
    });

    await expect(pending).resolves.toBe(`token ${"*".repeat(40)}`);
  });

  it("lists tools and sets tool permissions", async () => {
    const { connection, socket } = await connect();

    const pending = connection.listTools?.("s1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const listFrame = socket.lastFrame();

    expect(listFrame.method).toBe("_goose/unstable/tools/list");
    expect(listFrame.params).toEqual({ sessionId: "s1" });
    socket.respond(listFrame, {
      tools: [
        {
          name: "shell",
          description: "Run a command",
          parameters: ["command"],
          permission: "ask_before",
          inputSchema: {},
        },
      ],
    });
    await expect(pending).resolves.toEqual([
      expect.objectContaining({ name: "shell", permission: "ask_before" }),
    ]);

    const setting = connection.setToolPermissions?.([
      { toolName: "shell", permission: "never_allow" },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const setFrame = socket.lastFrame();

    expect(setFrame.method).toBe("_goose/unstable/tools/permissions/set");
    expect(setFrame.params).toEqual({
      toolPermissions: [{ toolName: "shell", permission: "never_allow" }],
    });
    socket.respond(setFrame, {});
    await setting;
  });

  it("lists agent mentions", async () => {
    const { connection, socket } = await connect();

    const pending = connection.listAgentMentions?.({
      cwd: "C:\\work",
      sessionId: "s1",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("_goose/unstable/agent-mentions/list");
    expect(frame.params).toEqual({ cwd: "C:\\work", sessionId: "s1" });
    socket.respond(frame, {
      agents: [
        {
          name: "reviewer",
          description: "代码审查",
          sourceType: "agent",
          mention: "@reviewer",
        },
      ],
    });
    await expect(pending).resolves.toEqual([
      expect.objectContaining({ name: "reviewer", mention: "@reviewer" }),
    ]);
  });

  it("fetches the context report", async () => {
    const { connection, socket } = await connect();

    const pending = connection.getContextReport?.("s1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("_goose/unstable/context/report");
    expect(frame.params).toEqual({ sessionId: "s1" });
    socket.respond(frame, {
      model: { modelName: "deepseek-flash", contextLimit: 131072 },
      totalTokens: 1200,
      segments: [
        { category: "system_prompt", label: "System prompt", tokenCount: 1000 },
      ],
      providerManagesContext: false,
      autoCompactionPending: true,
    });

    await expect(pending).resolves.toMatchObject({
      totalTokens: 1200,
      autoCompactionPending: true,
    });
  });

  it("answers elicitation requests through the registered handler", async () => {
    const { connection, socket } = await connect();
    const handler = vi.fn().mockResolvedValue({
      action: "accept",
      content: { name: "ok" },
    });
    connection.onElicitationRequest?.(handler);

    socket.request(77, "elicitation/create", {
      mode: "form",
      sessionId: "s1",
      message: "Pick a name",
      requestedSchema: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const response = socket.lastFrame();

    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Pick a name" }),
    );
    expect(response.id).toBe(77);
    expect(response.result).toEqual({ action: "accept", content: { name: "ok" } });
  });

  it("cancels elicitation requests when no handler is registered", async () => {
    const { socket } = await connect();

    socket.request(78, "elicitation/create", {
      mode: "form",
      sessionId: "s1",
      message: "Pick a name",
      requestedSchema: { type: "object", properties: {} },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const response = socket.lastFrame();

    expect(response.id).toBe(78);
    expect(response.result).toEqual({ action: "cancel" });
  });

  it("returns no tools when the agent omits them", async () => {
    const { connection, socket } = await connect();

    const pending = connection.listTools?.("s1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();
    socket.respond(frame, {});

    await expect(pending).resolves.toEqual([]);
  });

  it("forks a session at a message id", async () => {
    const { connection, socket } = await connect();

    const pending = connection.forkSession?.("s1", "C:\\work", "m2");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();

    expect(frame.method).toBe("session/fork");
    expect(frame.params).toEqual({
      sessionId: "s1",
      cwd: "C:\\work",
      _meta: { keepThroughMessageId: "m2" },
    });

    socket.respond(frame, { sessionId: "s2" });
    await expect(pending).resolves.toMatchObject({ sessionId: "s2" });
  });

  it("answers permission requests with cancelled when no handler is registered", async () => {
    const { socket } = await connect();

    socket.request(99, "session/request_permission", {
      sessionId: "session-1",
      toolCall: { toolCallId: "tool-1", title: "rm -rf temp" },
      options: [
        { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject_once", name: "Reject", kind: "reject_once" },
      ],
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    const response = socket.lastFrame();

    expect(response.id).toBe(99);
    expect(response.result).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("calls onClosed once when the socket closes twice", async () => {
    const { connection, socket } = await connect();
    let closes = 0;
    connection.onClosed(() => {
      closes += 1;
    });

    socket.close();
    socket.close();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(closes).toBe(1);
  });

  it("retries the initial connection while the sidecar starts", async () => {
    class FlakyWebSocket extends FakeWebSocket {
      static attempts = 0;

      constructor(url: string) {
        super(url, undefined, false);
        FlakyWebSocket.attempts += 1;
        const attempt = FlakyWebSocket.attempts;
        queueMicrotask(() => {
          if (attempt < 3) {
            this.emit("error", {});
          } else {
            this.readyState = 1;
            this.emit("open", {});
          }
        });
      }
    }

    FakeWebSocket.instances = [];
    const connection = await connectAcp({
      acpUrl: "ws://127.0.0.1:3284/acp",
      token: "s3cret",
      WebSocketImpl: FlakyWebSocket as unknown as typeof WebSocket,
      retryDelayMs: 1,
    });

    expect(FlakyWebSocket.attempts).toBe(3);
    expect(connection).toBeDefined();
  });
});

describe("dictation", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
  });

  it("reads dictation provider status", async () => {
    const { connection, socket } = await connect();

    const config = connection.dictationConfig?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();
    expect(frame.method).toBe("_goose/unstable/dictation/config");
    expect(frame.params).toEqual({});
    socket.respond(frame, {
      providers: { model: { configured: true, description: "uses chat model" } },
    });

    await expect(config).resolves.toEqual({
      providers: { model: { configured: true, description: "uses chat model" } },
    });
  });

  it("transcribes audio with the selected provider", async () => {
    const { connection, socket } = await connect();

    const text = connection.transcribeDictation?.(
      "YXVkaW8=",
      "audio/webm;codecs=opus",
      "model",
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();
    expect(frame.method).toBe("_goose/unstable/dictation/transcribe");
    expect(frame.params).toEqual({
      audio: "YXVkaW8=",
      mimeType: "audio/webm;codecs=opus",
      provider: "model",
    });
    socket.respond(frame, { text: "你好" });

    await expect(text).resolves.toBe("你好");
  });
});

describe("diagnostics", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
  });

  it("requests a session diagnostics report", async () => {
    const { connection, socket } = await connect();

    const report = connection.getDiagnostics?.("s1", "full");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = socket.lastFrame();
    expect(frame.method).toBe("_goose/unstable/diagnostics/get");
    expect(frame.params).toEqual({ sessionId: "s1", level: "full" });
    socket.respond(frame, {
      report: { system: { provider: "deepseek" }, errors: [] },
    });

    await expect(report).resolves.toEqual({
      system: { provider: "deepseek" },
      errors: [],
    });
  });
});
