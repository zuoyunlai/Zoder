import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadIdForSession } from "../threadBinding";
import type {
  InitializeResponse,
  PromptResponse,
  SessionInfo,
  SessionNotification,
  SessionUpdate,
} from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import { transcriptText } from "../acp/transcript";
import { branchSeed } from "../branchSeeds";
import {
  recordCapabilityProbe,
  resetCapabilityProbes,
} from "../backendCapabilities";
import { saveMcpServers, type McpServerConfig } from "../mcp";
import {
  getPromptLanguage,
  setModelStatusLineEnabled,
  setNextQuestionEnabled,
  setPromptLanguage,
} from "../preferences";
import {
  branchParentId,
  createAppStore,
  nextBranchName,
  type AppState,
} from "./store";

const snapshotMocks = vi.hoisted(() => ({
  checkpointTurn: vi.fn(
    async (..._args: unknown[]): Promise<string | null> => null,
  ),
  finishTurn: vi.fn(async (..._args: unknown[]): Promise<void> => {}),
  markSnapshotRaced: vi.fn(async (..._args: unknown[]): Promise<void> => {}),
  warmSnapshots: vi.fn(async (..._args: unknown[]): Promise<void> => {}),
}));

const transcriptMocks = vi.hoisted(() => ({
  transcriptArchiveContent: vi.fn((..._args: unknown[]) => "{}"),
  writeTranscriptArchive: vi.fn(
    async (..._args: unknown[]): Promise<unknown> => null,
  ),
}));

vi.mock("../snapshots", () => ({
  checkpointTurn: (...args: unknown[]) => snapshotMocks.checkpointTurn(...args),
  finishTurn: (...args: unknown[]) => snapshotMocks.finishTurn(...args),
  markSnapshotRaced: (...args: unknown[]) =>
    snapshotMocks.markSnapshotRaced(...args),
  warmSnapshots: (...args: unknown[]) => snapshotMocks.warmSnapshots(...args),
}));

vi.mock("../transcripts", () => ({
  transcriptArchiveContent: (...args: unknown[]) =>
    transcriptMocks.transcriptArchiveContent(...args),
  writeTranscriptArchive: (...args: unknown[]) =>
    transcriptMocks.writeTranscriptArchive(...args),
}));

beforeEach(() => {
  snapshotMocks.checkpointTurn.mockReset();
  snapshotMocks.checkpointTurn.mockResolvedValue(null);
  snapshotMocks.finishTurn.mockReset();
  snapshotMocks.finishTurn.mockResolvedValue(undefined);
  snapshotMocks.markSnapshotRaced.mockReset();
  snapshotMocks.markSnapshotRaced.mockResolvedValue(undefined);
  snapshotMocks.warmSnapshots.mockReset();
  snapshotMocks.warmSnapshots.mockResolvedValue(undefined);
  transcriptMocks.transcriptArchiveContent.mockReset();
  transcriptMocks.transcriptArchiveContent.mockReturnValue("{}");
  transcriptMocks.writeTranscriptArchive.mockReset();
  transcriptMocks.writeTranscriptArchive.mockResolvedValue(null);
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Full `initialize` handshake result, shaped like goose's (FR-006). */
const INITIALIZE_PAYLOAD: InitializeResponse = {
  protocolVersion: 1,
  agentInfo: { name: "goose", version: "1.61.1" },
  agentCapabilities: { loadSession: true, _meta: { goose: {} } } as never,
  authMethods: [{ id: "token", name: "Token" }],
};

class FakeConnection implements AcpConnection {
  loads = 0;
  failLoads = false;
  prompts = 0;
  lastPrompt: unknown = null;
  holdNext = false;
  holdLoads = false;
  failSteer = false;
  failPrompt = false;
  private releasePrompt: (() => void) | null = null;
  private releaseLoad: (() => void) | null = null;
  steered: Array<{
    sessionId: string;
    prompt: unknown;
    expectedRunId: string;
  }> = [];
  stopReason = "end_turn";
  archived: string[] = [];
  cancelled: string[] = [];
  exported: string[] = [];
  truncated: string[] = [];
  movedTo: string | null = null;
  recipeId: string | null = null;
  createdServers: unknown[] = [];
  loadedServers: unknown[] = [];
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

  initializeCalls = 0;
  failInitializeCount = 0;
  initializeResult: InitializeResponse = INITIALIZE_PAYLOAD;

  async initialize(): Promise<InitializeResponse> {
    this.initializeCalls += 1;
    if (this.failInitializeCount > 0) {
      this.failInitializeCount -= 1;
      throw new Error("sidecar not ready");
    }
    return this.initializeResult;
  }

  sessionList: Array<Record<string, unknown>> = [
    { sessionId: "s1", cwd: "C:\\", title: "One", updatedAt: "2026-12-03" },
    { sessionId: "s2", cwd: "C:\\", title: "Two", updatedAt: "2026-12-02" },
  ];
  forked: Array<[string, string, string | undefined]> = [];
  renamed: Array<[string, string]> = [];

  async listSessions() {
    return { sessions: this.sessionList } as never;
  }

  async forkSession(
    sessionId: string,
    cwd: string,
    keepThroughMessageId?: string,
  ) {
    this.forked.push([sessionId, cwd, keepThroughMessageId]);
    this.sessionList.push({
      sessionId: "s9",
      cwd,
      title: "Two (copy)",
      _meta: { parentSessionId: sessionId },
    });
    return { sessionId: "s9" } as never;
  }

  suggested: Array<[string, string]> = [];
  suggestion: string | null = "next question?";

  async suggestQuestion(sessionId: string, context: string) {
    this.suggested.push([sessionId, context]);
    return this.suggestion;
  }

  async renameSession(id: string, title: string) {
    this.renamed.push([id, title]);
    const session = this.sessionList.find((item) => item.sessionId === id);
    if (session) session.title = title;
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

  promptLanguages: string[] = [];

  async applyPromptLanguage(sessionId: string) {
    this.promptLanguages.push(sessionId);
  }

  private sessionReplays = new Map<string, SessionUpdate[]>();

  /** Scripts the transcript `session/load` replays for a single session. */
  replayForSession(sessionId: string, updates: SessionUpdate[]) {
    this.sessionReplays.set(sessionId, updates);
  }

  async loadSession(
    sessionId?: string,
    _cwd?: string,
    mcpServers?: unknown[],
  ) {
    this.loadedServers = mcpServers ?? [];
    this.loads += 1;
    if (this.holdLoads) {
      this.holdLoads = false;
      await new Promise<void>((resolve) => {
        this.releaseLoad = resolve;
      });
    }
    if (this.failLoads) throw new Error("load failed");
    const scripted =
      sessionId === undefined ? undefined : this.sessionReplays.get(sessionId);
    const replayId = scripted === undefined ? "s2" : sessionId!;
    for (const update of scripted ?? this.replay) {
      this.updateHandler({ sessionId: replayId, update });
    }
    return {} as never;
  }

  async prompt(_sessionId: string, prompt: unknown): Promise<PromptResponse> {
    this.prompts += 1;
    this.lastPrompt = prompt;
    if (this.holdNext) {
      this.holdNext = false;
      await new Promise<void>((resolve) => {
        this.releasePrompt = resolve;
      });
    }
    if (this.failPrompt) {
      throw new Error("prompt failed");
    }
    return {
      stopReason: this.stopReason,
      _meta: { goose: { promptMessageId: "prompt-1" } },
    } as never;
  }

  releasePendingPrompt() {
    this.releasePrompt?.();
    this.releasePrompt = null;
  }

  releasePendingLoad() {
    this.releaseLoad?.();
    this.releaseLoad = null;
  }

  async steer(
    sessionId: string,
    prompt: unknown,
    expectedRunId: string,
  ): Promise<unknown> {
    if (this.failSteer) throw new Error("no active run to steer");
    this.steered.push({ sessionId, prompt, expectedRunId });
    return { runId: expectedRunId, messageId: "steer_1" };
  }

  holdTruncate = false;
  private releaseTruncate: (() => void) | null = null;

  async truncateLastUser(sessionId: string) {
    this.truncated.push(sessionId);
    if (this.holdTruncate) {
      this.holdTruncate = false;
      await new Promise<void>((resolve) => {
        this.releaseTruncate = resolve;
      });
    }
  }

  releasePendingTruncate() {
    this.releaseTruncate?.();
    this.releaseTruncate = null;
  }

  async cancel(sessionId: string) {
    this.cancelled.push(sessionId);
  }
  async archiveSession(sessionId: string) {
    this.archived.push(sessionId);
  }
  async exportSession(sessionId: string, format: string) {
    this.exported.push(`${sessionId}:${format}`);
    return "data";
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

  toolList = [
    {
      name: "shell",
      description: "Run a command",
      parameters: ["command"],
      permission: "ask_before",
      inputSchema: {},
    },
  ];
  permissionUpdates: Array<
    Array<{ toolName: string; permission: string }>
  > = [];
  async listTools() {
    return this.toolList as never;
  }
  async setToolPermissions(
    entries: Array<{ toolName: string; permission: string }>,
  ) {
    this.permissionUpdates.push(entries);
  }

  agentMentionQueries: unknown[] = [];
  agentMentions = [
    {
      name: "reviewer",
      description: "代码审查",
      sourceType: "agent",
      mention: "@reviewer",
    },
  ];
  async listAgentMentions(options: unknown) {
    this.agentMentionQueries.push(options);
    return this.agentMentions as never;
  }

  contextReport = {
    model: { modelName: "deepseek-flash", contextLimit: 131072 },
    totalTokens: 1200,
    segments: [
      { category: "system_prompt", label: "System prompt", tokenCount: 1200 },
    ],
    providerManagesContext: false,
    autoCompactionPending: false,
  };
  failContextReport = false;
  async getContextReport() {
    if (this.failContextReport) throw new Error("context report failed");
    return this.contextReport as never;
  }

  private elicitationHandler:
    | ((request: unknown) => Promise<unknown>)
    | null = null;
  onElicitationRequest(handler: (request: never) => Promise<never>) {
    this.elicitationHandler = handler as never;
  }
  emitElicitation(request: unknown): Promise<unknown> {
    return (
      this.elicitationHandler?.(request) ?? Promise.resolve({ action: "cancel" })
    );
  }

  onSessionUpdate(handler: (notification: SessionNotification) => void) {
    this.updateHandler = handler;
  }
  setReplay(updates: SessionUpdate[]) {
    this.replay = updates;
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
    if (!this.permissionHandler) {
      throw new Error("permission handler is not registered");
    }
    return this.permissionHandler(request);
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

/** A store bound to a named backend, as the desktop backend reports it. */
function makeScopedStore(
  connection: FakeConnection,
  backendId: string,
  backendKind = "stdio",
) {
  return createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\",
    backendId,
    backendKind,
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

  it("retries the initial connection while the sidecar becomes ready", async () => {
    vi.useFakeTimers();
    try {
      const conn = new FakeConnection();
      conn.failInitializeCount = 2;
      const store = makeStore(conn);

      const init = store.getState().init();
      await vi.advanceTimersByTimeAsync(1000);
      await init;

      expect(conn.initializeCalls).toBe(3);
      expect(store.getState().status).toBe("ready");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stores the typed initialize result as backendInfo", async () => {
    const conn = new FakeConnection();
    const store = makeStore(conn);
    expect(store.getState().backendInfo).toBeNull();

    await store.getState().init();

    expect(store.getState().backendInfo).toEqual(INITIALIZE_PAYLOAD);
  });

  it("stores backendInfo from the attempt that finally handshakes", async () => {
    vi.useFakeTimers();
    try {
      const conn = new FakeConnection();
      conn.failInitializeCount = 1;
      const store = makeStore(conn);

      const init = store.getState().init();
      await vi.advanceTimersByTimeAsync(1000);
      await init;

      expect(conn.initializeCalls).toBe(2);
      expect(store.getState().backendInfo).toEqual(INITIALIZE_PAYLOAD);
    } finally {
      vi.useRealTimers();
    }
  });

  it("replaces backendInfo with the payload of the new backend", async () => {
    const first = new FakeConnection();
    const second = new FakeConnection();
    second.initializeResult = {
      ...INITIALIZE_PAYLOAD,
      agentInfo: { name: "goose", version: "1.62.0" },
    };
    const store = makeReconnectStore(first, second);

    await store.getState().init();
    expect(store.getState().backendInfo).toEqual(INITIALIZE_PAYLOAD);

    await store.getState().resetBackend();

    expect(store.getState().backendInfo).toEqual(second.initializeResult);
    expect(store.getState().backendInfo?.agentInfo?.version).toBe("1.62.0");
  });

  it("keeps no backendInfo when the replacement runtime never handshakes", async () => {
    vi.useFakeTimers();
    try {
      class FailingInitializeConnection extends FakeConnection {
        async initialize(): Promise<never> {
          this.initializeCalls += 1;
          throw new Error("sidecar not ready");
        }
      }
      const first = new FakeConnection();
      const failing = new FailingInitializeConnection();
      const store = makeReconnectStore(first, failing);

      await store.getState().init();
      expect(store.getState().backendInfo).toEqual(INITIALIZE_PAYLOAD);

      const reset = store.getState().resetBackend();
      await vi.advanceTimersByTimeAsync(60_000);
      await reset;

      // The retry budget was spent and the replacement never handshook: the
      // reset's clear must survive instead of falling back to the old payload.
      expect(failing.initializeCalls).toBeGreaterThan(1);
      expect(store.getState().backendInfo).toBeNull();
      expect(store.getState().status).toBe("error");
    } finally {
      vi.useRealTimers();
    }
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
    });
    expect(transcriptText(store.getState().items[1])).toBe("历史回答");

    await store.getState().openSession("s2");
    expect(store.getState().items).toHaveLength(2);
  });

  it("restores a session view on switch-back without duplicating history", async () => {
    const connection = new FakeConnection();
    connection.replayForSession("s1", []);
    const store = makeStore(connection);
    await store.getState().init();

    await store.getState().openSession("s2");
    store.setState({ notice: "当前提示" });
    expect(store.getState().items).toHaveLength(2);

    await store.getState().openSession("s1");
    expect(store.getState().currentId).toBe("s1");
    expect(store.getState().notice).toBeNull();
    expect(store.getState().items).toHaveLength(0);

    await store.getState().openSession("s2");

    expect(store.getState().currentId).toBe("s2");
    expect(
      store.getState().items.filter((item) => item.kind === "user"),
    ).toHaveLength(1);
    expect(store.getState().items).toHaveLength(2);
    expect(transcriptText(store.getState().items[1])).toBe("历史回答");
    expect(store.getState().notice).toBe("当前提示");
  });

  it("previews a background transcript and reconciles the replay exactly once", async () => {
    const connection = new FakeConnection();
    connection.replayForSession("s1", []);
    connection.replayForSession("s2", []);
    const store = makeStore(connection);
    await store.getState().init();

    await store.getState().openSession("s2");
    await store.getState().openSession("s1");
    expect(store.getState().currentId).toBe("s1");
    expect(store.getState().items).toHaveLength(0);

    const background: SessionUpdate[] = [
      {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "后台问题" },
      },
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "后台回复" },
      },
    ];
    for (const update of background) connection.emitUpdate("s2", update);

    // The background turn only lands in the cache, never in the open view.
    expect(store.getState().currentId).toBe("s1");
    expect(store.getState().items).toHaveLength(0);

    // By now the sidecar has the turn persisted and replays it on load.
    connection.replayForSession("s2", background);
    connection.holdLoads = true;
    const switching = store.getState().openSession("s2");
    await vi.waitFor(() => expect(connection.loads).toBe(3));

    // Preview from the snapshot, before the replay is reconciled.
    expect(store.getState().items).toHaveLength(2);
    expect(transcriptText(store.getState().items[1])).toBe("后台回复");

    connection.releasePendingLoad();
    await switching;

    expect(store.getState().items).toHaveLength(2);
    expect(
      store.getState().items.filter((item) => item.kind === "user"),
    ).toHaveLength(1);
    expect(
      store
        .getState()
        .items.filter((item) => transcriptText(item) === "后台回复"),
    ).toHaveLength(1);
  });

  it("clears the replay capture when a captured load fails", async () => {
    const connection = new FakeConnection();
    connection.replayForSession("s1", []);
    const store = makeStore(connection);
    await store.getState().init();

    await store.getState().openSession("s2");
    expect(store.getState().items).toHaveLength(2);
    await store.getState().openSession("s1");

    // Switching back restores s2's snapshot, so its reload is captured.
    connection.failLoads = true;
    await store.getState().openSession("s2");

    expect(store.getState().currentId).toBe("s2");
    expect(store.getState().status).toBe("error");
    expect(store.getState().error).toBe("load failed");
    // The restored snapshot survives the failed reload instead of emptying.
    expect(store.getState().items).toHaveLength(2);
    expect(transcriptText(store.getState().items[1])).toBe("历史回答");

    // A capture left behind by the failed load would swallow later updates
    // into a buffer nothing ever reconciles.
    connection.emitUpdate("s2", {
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "失败后提问" },
    });

    expect(store.getState().items).toHaveLength(3);
    expect(transcriptText(store.getState().items[2])).toBe("失败后提问");
  });

  it("does not restore a snapshot into the in-flight reload reset", async () => {
    const connection = new FakeConnection();
    connection.replayForSession("s1", [
      {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "s1 历史问题" },
      },
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "s1 历史回答" },
      },
    ]);
    const store = makeStore(connection);
    await store.getState().init();

    await store.getState().openSession("s2");
    await store.getState().openSession("s1");
    expect(store.getState().items).toHaveLength(2);
    // s2 now keeps a snapshot the in-flight reload will restore first.

    const persisted: SessionUpdate[] = [
      {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "历史问题" },
      },
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "历史回答" },
      },
      {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "追问" },
      },
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "追问回答" },
      },
    ];
    connection.replayForSession("s2", persisted);
    connection.holdLoads = true;
    const held = store.getState().openSession("s2");
    await vi.waitFor(() => expect(connection.loads).toBe(3));

    // Preview from the snapshot while the reload is still in flight.
    expect(store.getState().items).toHaveLength(2);

    // Leave and come back while that reload is still running.
    await store.getState().openSession("s1");
    expect(store.getState().items).toHaveLength(2);
    const reopened = store.getState().openSession("s2");

    // The in-flight branch owns the view: empty, not the stale snapshot.
    expect(store.getState().currentId).toBe("s2");
    expect(store.getState().items).toHaveLength(0);
    // Re-entering an in-flight session reuses its load instead of starting one.
    expect(connection.loads).toBe(4);

    connection.releasePendingLoad();
    await Promise.all([held, reopened]);

    // The replay fills the view exactly once; the snapshot never prepends.
    const items = store.getState().items;
    expect(items).toHaveLength(4);
    expect(transcriptText(items[0])).toBe("历史问题");
    expect(items.filter((item) => item.kind === "user")).toHaveLength(2);
    expect(
      items.filter((item) => transcriptText(item) === "追问回答"),
    ).toHaveLength(1);
    expect(connection.loads).toBe(4);
  });

  it("loads another session's transcript for export without switching", async () => {
    const store = makeStore();
    await store.getState().init();
    await store.getState().openSession("s1");
    expect(store.getState().currentId).toBe("s1");

    const items = await store.getState().loadSessionItems("s2");

    expect(items).toHaveLength(2);
    expect(transcriptText(items[1])).toBe("历史回答");
    expect(store.getState().currentId).toBe("s1");
    expect(store.getState().items).toHaveLength(0);
  });

  it("marks a replayed turn without a reply as interrupted", async () => {
    const connection = new FakeConnection();
    connection.setReplay([
      {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "未完成的提问" },
      },
    ]);
    const store = makeStore(connection);
    await store.getState().init();

    await store.getState().openSession("s2");

    expect(store.getState().items).toHaveLength(2);
    expect(store.getState().items[1]).toMatchObject({
      kind: "error",
      text: "上一轮回复在完成前中断",
    });
  });

  it("does not mark a replayed turn that has a reply", async () => {
    const store = makeStore();
    await store.getState().init();

    await store.getState().openSession("s2");

    expect(
      store.getState().items.some((item) => item.kind === "error"),
    ).toBe(false);
  });

  it("prepends a harness status line when enabled", async () => {
    setModelStatusLineEnabled(true);
    try {
      const connection = new FakeConnection();
      const store = makeStore(connection);
      await store.getState().init();

      await store.getState().send("hello");

      const blocks = connection.lastPrompt as Array<{
        type: string;
        text?: string;
      }>;
      expect(blocks[0].type).toBe("text");
      expect(blocks[0].text).toMatch(/^\[harness\] /);
      expect(blocks[1]).toEqual({ type: "text", text: "hello" });
    } finally {
      setModelStatusLineEnabled(false);
    }
  });

  it("suggests a next question after a completed turn", async () => {
    setNextQuestionEnabled(true);
    try {
      const connection = new FakeConnection();
      const store = makeStore(connection);
      await store.getState().init();

      await store.getState().send("hello");
      for (
        let index = 0;
        index < 20 && !store.getState().suggestion;
        index += 1
      ) {
        await tick();
      }

      expect(connection.suggested.length).toBeGreaterThan(0);
      expect(connection.suggested[0][1]).toContain("User: hello");
      expect(store.getState().suggestion).toBe("next question?");
    } finally {
      setNextQuestionEnabled(false);
    }
  });

  it("prompts before the snapshot finishes", async () => {
    let resolveCheckpoint: (value: string | null) => void = () => {};
    snapshotMocks.checkpointTurn.mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          resolveCheckpoint = resolve;
        }),
    );
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();

    const sending = store.getState().send("hello");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    expect(snapshotMocks.finishTurn).not.toHaveBeenCalled();

    connection.releasePendingPrompt();
    resolveCheckpoint("cp1");
    await sending;

    expect(snapshotMocks.markSnapshotRaced).not.toHaveBeenCalled();
    expect(snapshotMocks.finishTurn).toHaveBeenCalledWith(
      store.getState().workspace,
      expect.any(String),
      "cp1",
    );
  });

  it("marks a checkpoint raced when a writing tool starts early", async () => {
    let resolveCheckpoint: (value: string | null) => void = () => {};
    snapshotMocks.checkpointTurn.mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          resolveCheckpoint = resolve;
        }),
    );
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();

    const sending = store.getState().send("hello");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    const sessionId = store.getState().currentId;
    expect(sessionId).toBeTruthy();
    connection.emitUpdate(sessionId as string, {
      sessionUpdate: "tool_call",
      toolCallId: "tool-1",
      title: "shell",
      kind: "execute",
      status: "pending",
    } as never);

    connection.releasePendingPrompt();
    resolveCheckpoint("cp2");
    await sending;

    expect(snapshotMocks.markSnapshotRaced).toHaveBeenCalledWith(
      store.getState().workspace,
      sessionId,
      "cp2",
    );
    expect(snapshotMocks.finishTurn).toHaveBeenCalledWith(
      store.getState().workspace,
      sessionId,
      "cp2",
    );
  });

  it("does not mark a checkpoint raced after the snapshot has finished", async () => {
    let resolveCheckpoint: (value: string | null) => void = () => {};
    snapshotMocks.checkpointTurn.mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          resolveCheckpoint = resolve;
        }),
    );
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();

    const sending = store.getState().send("hello");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    resolveCheckpoint("cp3");
    await tick();
    const sessionId = store.getState().currentId as string;
    connection.emitUpdate(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "tool-1",
      title: "edit",
      kind: "edit",
      status: "pending",
    } as never);

    connection.releasePendingPrompt();
    await sending;

    expect(snapshotMocks.markSnapshotRaced).not.toHaveBeenCalled();
    expect(snapshotMocks.finishTurn).toHaveBeenCalledWith(
      store.getState().workspace,
      sessionId,
      "cp3",
    );
  });

  it("archives the transcript when a compaction usage arrives", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");
    const sessionId = store.getState().currentId as string;

    connection.emitCustom({
      sessionId,
      update: {
        sessionUpdate: "message_usage",
        usage: { inputTokens: 4, isCompaction: true },
      },
    });
    await tick();

    expect(transcriptMocks.transcriptArchiveContent).toHaveBeenCalledWith(
      sessionId,
      expect.any(Array),
    );
    expect(transcriptMocks.writeTranscriptArchive).toHaveBeenCalledWith(
      sessionId,
      "{}",
      "bundled",
    );

    connection.emitCustom({
      sessionId,
      update: {
        sessionUpdate: "message_usage",
        usage: { inputTokens: 2 },
      },
    });
    await tick();
    expect(transcriptMocks.writeTranscriptArchive).toHaveBeenCalledTimes(1);
  });

  it("attaches per-message usage to the matching assistant item", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");
    const sessionId = store.getState().currentId as string;

    connection.emitUpdate(sessionId, {
      sessionUpdate: "agent_message_chunk",
      messageId: "m9",
      _meta: { goose: { messageId: "m9" } },
      content: { type: "text", text: "回答" },
    } as never);

    connection.emitCustom({
      sessionId,
      update: {
        sessionUpdate: "message_usage",
        messageId: "m9",
        usage: {
          inputTokens: 1000,
          outputTokens: 200,
          totalTokens: 1200,
          elapsedMs: 1000,
          timeToFirstTokenMs: 200,
          cost: 0.001,
          costSource: "estimated",
        },
      },
    });
    await tick();

    const item = store.getState().items.at(-1);
    expect(item).toMatchObject({ kind: "assistant", messageId: "m9" });
    expect(item).toMatchObject({
      usage: { outputTokens: 200, timeToFirstTokenMs: 200 },
    });
  });

  it("marks the timeline when a compaction happens", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");
    const sessionId = store.getState().currentId as string;

    connection.emitCustom({
      sessionId,
      update: {
        sessionUpdate: "message_usage",
        usage: { inputTokens: 4, isCompaction: true },
      },
    });
    await tick();

    expect(store.getState().items.at(-1)).toMatchObject({
      kind: "notice",
      text: "上下文已压缩",
    });
  });

  it("does not mark a checkpoint raced for read-only tools", async () => {    let resolveCheckpoint: (value: string | null) => void = () => {};
    snapshotMocks.checkpointTurn.mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          resolveCheckpoint = resolve;
        }),
    );
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();

    const sending = store.getState().send("hello");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    const sessionId = store.getState().currentId as string;
    connection.emitUpdate(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "tool-2",
      title: "read file",
      kind: "read",
      status: "pending",
    } as never);

    connection.releasePendingPrompt();
    resolveCheckpoint("cp3");
    await sending;

    expect(snapshotMocks.markSnapshotRaced).not.toHaveBeenCalled();
    expect(snapshotMocks.finishTurn).toHaveBeenCalledWith(
      store.getState().workspace,
      sessionId,
      "cp3",
    );
  });

  it("starts a new session while another turn is running", async () => {
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const first = store.getState().send("first");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    expect(store.getState().running).toEqual(["s2"]);

    await store.getState().newSession();
    expect(store.getState().currentId).toBe("s3");
    expect(store.getState().status).toBe("ready");
    expect(store.getState().running).toEqual(["s2"]);

    await store.getState().send("hi");
    expect(connection.prompts).toBe(2);
    expect(store.getState().status).toBe("ready");
    expect(store.getState().running).toEqual(["s2"]);

    connection.releasePendingPrompt();
    await first;
    expect(store.getState().running).toEqual([]);
  });

  it("saves the prompt language and applies it to the active session", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().newSession();

    await store.getState().setPromptLanguage("zh");

    expect(getPromptLanguage()).toBe("zh");
    expect(connection.promptLanguages).toEqual(["s3"]);
    setPromptLanguage("off");
  });

  it("cancels other running sessions when switching workspace", async () => {
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const first = store.getState().send("first");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: "run-1" } },
    } as never);
    await store.getState().newSession();

    await store.getState().setWorkspace("C:\\other");

    expect(connection.cancelled).toContain("s2");
    connection.releasePendingPrompt();
    await first;
  });

  it("does not replay the same session twice when opened concurrently", async () => {
    const connection = new FakeConnection();
    connection.holdLoads = true;
    const store = makeStore(connection);
    await store.getState().init();

    const first = store.getState().openSession("s2");
    const second = store.getState().openSession("s2");
    await vi.waitFor(() => expect(connection.loads).toBe(1));
    connection.releasePendingLoad();
    await Promise.all([first, second]);

    expect(connection.loads).toBe(1);
    expect(store.getState().items).toHaveLength(2);
  });

  it("does not reload the active session while it is streaming", async () => {
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const first = store.getState().send("first");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    const itemCount = store.getState().items.length;

    await store.getState().openSession("s2");

    expect(store.getState().status).toBe("streaming");
    expect(connection.loads).toBe(1);
    expect(store.getState().items).toHaveLength(itemCount);

    connection.releasePendingPrompt();
    await first;
  });

  it("keeps a prompt on its original session if the user switches while connecting", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const sending = store.getState().send("for s2");
    await store.getState().openSession("s1");
    await sending;

    expect(connection.prompts).toBe(0);

    await store.getState().openSession("s2");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    expect(connection.lastPrompt).toEqual([{ type: "text", text: "for s2" }]);
  });

  it("reloads a session re-selected while its first load is still running", async () => {
    const connection = new FakeConnection();
    connection.holdLoads = true;
    const store = makeStore(connection);
    await store.getState().init();

    const first = store.getState().openSession("s2");
    await vi.waitFor(() => expect(connection.loads).toBe(1));
    await store.getState().openSession("s1");
    const reselect = store.getState().openSession("s2");

    connection.releasePendingLoad();
    await first;
    await reselect;
    await vi.waitFor(() => expect(connection.loads).toBe(3));
    expect(store.getState().currentId).toBe("s2");
    expect(store.getState().items).toHaveLength(2);
  });

  it("drops a background session's queue when it is archived", async () => {
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const first = store.getState().send("first");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    await store.getState().send("stale follow-up");
    expect(store.getState().queued).toBe(1);

    await store.getState().openSession("s1");
    await store.getState().archiveSession("s2");
    await store.getState().unarchiveSession("s2");
    await store.getState().openSession("s2");
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(connection.prompts).toBe(1);
    expect(store.getState().queued).toBe(0);

    connection.releasePendingPrompt();
    await first;
  });

  it("moves a session to another working directory", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();

    await store.getState().moveSession("s2", "C:\\work\\two");

    expect(connection.movedTo).toBe("C:\\work\\two");
  });

  it("queues a message sent during a turn and sends it afterwards", async () => {
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const first = store.getState().send("first");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));

    await store.getState().send("second");

    expect(store.getState().queued).toBe(1);
    expect(store.getState().status).toBe("streaming");
    expect(store.getState().notice).toBe("已加入队列，本轮结束后发送");
    expect(
      store
        .getState()
        .items.filter((item) => item.kind === "user")
        .map((item) => (item.kind === "user" ? item.text : "")),
    ).toEqual(["历史问题", "first"]);

    connection.releasePendingPrompt();
    await first;

    await vi.waitFor(() => expect(connection.prompts).toBe(2));
    expect(connection.lastPrompt).toEqual([{ type: "text", text: "second" }]);
    expect(store.getState().queued).toBe(0);
  });

  it("waits for the running turn before exporting", async () => {
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const first = store.getState().send("first");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));

    const exporting = store.getState().exportSession("s2", "markdown");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(connection.exported).toHaveLength(0);

    connection.releasePendingPrompt();
    await first;
    await expect(exporting).resolves.toBe("data");
    expect(connection.exported).toEqual(["s2:markdown"]);
  });

  it("refuses export before waiting when the backend cannot export", async () => {
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");
    // Non-goose backend whose sessionOps probe returned -32601.
    store.setState({
      backendInfo: {
        protocolVersion: 1,
        agentInfo: { name: "claude", version: "1.0.0" },
        agentCapabilities: {},
      },
    });
    recordCapabilityProbe("sessionOps", false);
    const resetProbe = () => resetCapabilityProbes();

    const first = store.getState().send("first");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));

    // A deadline far below the 15s idle wait still proves the short-circuit while
    // leaving a loaded machine room to schedule the rejection before it fires.
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      store
        .getState()
        .exportSession("s2", "markdown")
        .then(
          () => "exported",
          (error: Error) => error.message,
        ),
      new Promise((resolve) => {
        deadline = setTimeout(() => resolve("still waiting"), 2000);
      }),
    ]);
    clearTimeout(deadline);
    // The probed `off` answer must short-circuit the 15s idle wait.
    expect(outcome).toBe("当前后端不支持导出会话");
    resetProbe();
    expect(connection.exported).toHaveLength(0);

    connection.releasePendingPrompt();
    await first;
  });

  it("restores queued follow-ups when the store is recreated", async () => {
    const firstConnection = new FakeConnection();
    firstConnection.holdNext = true;
    const store = makeStore(firstConnection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const first = store.getState().send("first");
    await vi.waitFor(() => expect(firstConnection.prompts).toBe(1));
    await store.getState().send("persisted follow-up");
    expect(store.getState().queued).toBe(1);

    const secondConnection = new FakeConnection();
    const restored = makeStore(secondConnection);
    await restored.getState().init();
    await restored.getState().openSession("s2");

    await vi.waitFor(() => expect(secondConnection.prompts).toBe(1));
    expect(secondConnection.lastPrompt).toEqual([
      { type: "text", text: "persisted follow-up" },
    ]);
    expect(restored.getState().queued).toBe(0);

    await store.getState().openSession("s1");
    firstConnection.releasePendingPrompt();
    await first;
  });

  it("sends a queued message when returning after the turn ended", async () => {
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const first = store.getState().send("first");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    await store.getState().send("queued later");
    expect(store.getState().queued).toBe(1);

    await store.getState().openSession("s1");
    expect(store.getState().queued).toBe(0);
    connection.releasePendingPrompt();
    await first;
    expect(connection.prompts).toBe(1);

    await store.getState().openSession("s2");
    await vi.waitFor(() => expect(connection.prompts).toBe(2));
    expect(connection.lastPrompt).toEqual([
      { type: "text", text: "queued later" },
    ]);
  });

  it("drains a steer fallback immediately when the run already ended", async () => {
    const connection = new FakeConnection();
    connection.failSteer = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: "run-gone" } },
    } as never);

    await store.getState().steer("fallback text");

    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    expect(connection.lastPrompt).toEqual([
      { type: "text", text: "fallback text" },
    ]);
    expect(store.getState().queued).toBe(0);
  });

  it("steers the active run with its run id", async () => {
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const first = store.getState().send("first");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: "run-1" } },
    } as never);

    await store.getState().steer("insert this");

    expect(connection.steered).toEqual([
      {
        sessionId: "s2",
        prompt: [{ type: "text", text: "insert this" }],
        expectedRunId: "run-1",
      },
    ]);
    expect(store.getState().notice).toBe("已插话，将在下一步生效");
    expect(store.getState().queued).toBe(0);

    connection.releasePendingPrompt();
    await first;
  });

  it("stops a prompt that hangs without updates", async () => {
    vi.useFakeTimers();
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const sending = store.getState().send("first");
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.prompts).toBe(1);

    await vi.advanceTimersByTimeAsync(10 * 60 * 1000 + 30 * 1000);

    expect(store.getState().status).toBe("error");
    expect(store.getState().error).toContain("10 分钟");
    expect(connection.cancelled).toContain("s2");
    await sending;
    vi.useRealTimers();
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

  it("explains a turn that ended with only thinking and tool calls", async () => {
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const sending = store.getState().send("继续");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    connection.emitUpdate("s2", {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "先改文件" },
    });
    connection.emitUpdate("s2", {
      sessionUpdate: "tool_call",
      toolCallId: "tool-1",
      title: "edit",
      status: "completed",
    } as never);
    connection.releasePendingPrompt();
    await sending;

    expect(store.getState().notice).toBe(
      "本轮没有文字回复：模型只进行了思考或工具调用。可展开「思考过程」查看，或发消息让它总结结果。",
    );
  });

  it("keeps the output-limit notice ahead of the empty-reply notice", async () => {
    const connection = new FakeConnection();
    connection.stopReason = "max_tokens";
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const sending = store.getState().send("继续");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    connection.emitUpdate("s2", {
      sessionUpdate: "tool_call",
      toolCallId: "tool-1",
      title: "edit",
      status: "completed",
    } as never);
    connection.releasePendingPrompt();
    await sending;

    expect(store.getState().notice).toBe(
      "已达到输出上限，回复可能不完整",
    );
  });

  it("stays quiet when the turn ends with an assistant text reply", async () => {
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const sending = store.getState().send("继续");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    connection.emitUpdate("s2", {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "全部完成了" },
    });
    connection.releasePendingPrompt();
    await sending;

    expect(store.getState().notice).toBeNull();
  });

  it("explains an empty regenerate the same way", async () => {
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const regenerating = store.getState().regenerate();
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    connection.emitUpdate("s2", {
      sessionUpdate: "tool_call",
      toolCallId: "tool-1",
      title: "edit",
      status: "completed",
    } as never);
    connection.releasePendingPrompt();
    await regenerating;

    expect(store.getState().notice).toBe(
      "本轮没有文字回复：模型只进行了思考或工具调用。可展开「思考过程」查看，或发消息让它总结结果。",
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
    const lastItem = store.getState().items.at(-1);
    expect(lastItem).toMatchObject({
      kind: "assistant",
    });
    expect(transcriptText(lastItem!)).toBe("当前会话");
  });

  it("keeps permission requests from sessions that are not visible", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    const pending = connection.requestPermission({
      sessionId: "s2",
      toolCall: { toolCallId: "t1", title: "写文件" },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });

    expect(store.getState().permission).toBeNull();
    expect(store.getState().attention).toEqual([
      expect.objectContaining({
        sessionId: "s2",
        kind: "permission",
        title: "写文件",
      }),
    ]);

    await store.getState().openSession("s2");
    expect(store.getState().permission?.title).toBe("写文件");

    store.getState().answerPermission("allow");
    await expect(pending).resolves.toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
  });

  it("attributes permissions, attention and the current session to a Zoder thread (P0 T008)", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    expect(store.getState().currentThreadId).toBe(
      threadIdForSession("bundled", "s1"),
    );

    const pending = connection.requestPermission({
      sessionId: store.getState().currentId as string,
      toolCall: { toolCallId: "t1", title: "写文件" },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });

    const attention = store.getState().attention[0];
    expect(attention.backendId).toBe("bundled");
    expect(attention.threadId).toBe(threadIdForSession("bundled", "s1"));

    store.getState().answerPermission("allow");
    await expect(pending).resolves.toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
  });

  it("redacts secrets in permission details", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    const pending = connection.requestPermission({
      sessionId: store.getState().currentId as string,
      toolCall: {
        toolCallId: "t1",
        title: "运行命令",
        rawInput: {
          command: "export KEY=sk-abcdefghijklmnopqrstuvwxyz012345",
        },
      },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });

    const details = store.getState().permission?.details ?? "";
    expect(details).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(details).toContain("*".repeat(20));

    store.getState().answerPermission("allow");
    await pending;
  });

  it("adds a done attention item when a background run ends", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: "run-2" } },
    } as never);
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: null } },
    } as never);

    expect(store.getState().attention).toEqual([
      expect.objectContaining({
        sessionId: "s2",
        kind: "done",
        title: "",
        summary: "Two",
        read: false,
      }),
    ]);
  });

  it("does not add a done attention item for the visible session", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    connection.emitUpdate("s1", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: "run-1" } },
    } as never);
    connection.emitUpdate("s1", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: null } },
    } as never);

    expect(store.getState().attention).toEqual([]);
  });

  it("restores persisted attention in a new store", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: "run-2" } },
    } as never);
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: null } },
    } as never);
    const item = store.getState().attention[0];

    const restored = makeStore(new FakeConnection());

    expect(restored.getState().attention).toEqual([item]);
  });

  it("activates an attention item by opening its session and marking it read", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: "run-2" } },
    } as never);
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: null } },
    } as never);
    const item = store.getState().attention[0];

    await store.getState().activateAttention(item.id);

    expect(store.getState().currentId).toBe("s2");
    expect(store.getState().attention[0]).toMatchObject({
      id: item.id,
      read: true,
    });
  });

  it("keeps a permission item unread after activating it", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    const pending = connection.requestPermission({
      sessionId: "s2",
      toolCall: { toolCallId: "t1", title: "写文件" },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });
    const item = store.getState().attention[0];

    await store.getState().activateAttention(item.id);

    expect(store.getState().currentId).toBe("s2");
    expect(store.getState().permission?.title).toBe("写文件");
    expect(store.getState().attention[0]).toMatchObject({
      id: item.id,
      read: false,
    });

    store.getState().answerPermission("allow");
    await pending;
    expect(store.getState().attention).toEqual([]);
  });

  it("adds an error attention item when a background run fails", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    connection.holdNext = true;
    connection.failPrompt = true;
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    const running = store.getState().send("hi");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));
    connection.emitUpdate("s1", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: "run-1" } },
    } as never);
    await store.getState().openSession("s2");
    connection.emitUpdate("s1", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: null } },
    } as never);
    connection.releasePendingPrompt();
    await running;

    expect(store.getState().attention).toEqual([
      expect.objectContaining({
        sessionId: "s1",
        kind: "error",
        summary: "One",
        read: false,
      }),
    ]);

    connection.emitUpdate("s1", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: null } },
    } as never);
    expect(store.getState().attention).toEqual([
      expect.objectContaining({ sessionId: "s1", kind: "error" }),
    ]);
  });

  it("cancels a pending permission and clears attention when archiving a background session", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    let response: unknown = null;
    const pending = connection.requestPermission({
      sessionId: "s2",
      toolCall: { toolCallId: "t1", title: "写文件" },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });
    void pending.then((value) => {
      response = value;
    });
    expect(store.getState().attention).toHaveLength(1);

    await store.getState().archiveSession("s2");
    await tick();

    expect(response).toEqual({ outcome: { outcome: "cancelled" } });
    expect(store.getState().attention).toEqual([]);
  });

  it("clears the visible permission when creating a new session", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    const pending = connection.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId: "t1", title: "写文件" },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });
    expect(store.getState().permission?.title).toBe("写文件");

    await store.getState().newSession();
    expect(store.getState().permission).toBeNull();

    await store.getState().openSession("s1");
    expect(store.getState().permission?.title).toBe("写文件");
    store.getState().rejectPermission();
    await pending;
  });

  it("does not dismiss a pending permission", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    const pending = connection.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId: "t1", title: "写文件" },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });
    const item = store.getState().attention[0];
    store.getState().dismissAttention(item.id);

    expect(store.getState().attention).toEqual([item]);

    store.getState().answerPermission("allow");
    await pending;
  });

  it("cancels pending permissions and clears permission attention on connection close", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    const pending = connection.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId: "t1", title: "写文件" },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });
    expect(store.getState().attention).toHaveLength(1);

    connection.emitClosed();

    await expect(pending).resolves.toEqual({
      outcome: { outcome: "cancelled" },
    });
    expect(store.getState().attention).toEqual([]);
  });

  it("preserves done attention and clears permission attention on workspace switch", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");

    const pending = connection.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId: "t1", title: "写文件" },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: "run-2" } },
    } as never);
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: null } },
    } as never);
    const done = store
      .getState()
      .attention.find((item) => item.kind === "done");
    expect(done).toBeDefined();

    await store.getState().setWorkspace("D:\\proj");

    expect(store.getState().attention).toEqual([done]);
    await expect(pending).resolves.toEqual({
      outcome: { outcome: "cancelled" },
    });
  });

  it("activates a done attention item in another workspace", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    connection.sessionList = [
      { sessionId: "s1", cwd: "C:\\", title: "One" },
      { sessionId: "s2", cwd: "D:\\proj", title: "Two" },
    ];
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: "run-2" } },
    } as never);
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: null } },
    } as never);
    const item = store.getState().attention[0];

    await store.getState().activateAttention(item.id);

    expect(store.getState().workspace).toBe("D:\\proj");
    expect(store.getState().currentId).toBe("s2");
    expect(store.getState().attention[0]).toMatchObject({
      id: item.id,
      read: true,
    });
  });

  it("keeps the workspace when activating a permission from another workspace", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    connection.sessionList = [
      { sessionId: "s1", cwd: "C:\\", title: "One" },
      { sessionId: "s2", cwd: "D:\\proj", title: "Two" },
    ];
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");
    const pending = connection.requestPermission({
      sessionId: "s2",
      toolCall: { toolCallId: "t1", title: "写文件" },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });
    const item = store.getState().attention[0];

    await store.getState().activateAttention(item.id);

    expect(store.getState().workspace).toBe("C:\\");
    expect(store.getState().currentId).toBe("s1");
    expect(store.getState().notice).toBe(
      "该审批属于其他工作区，请先切换工作区",
    );

    await store.getState().openSession("s2");
    store.getState().rejectPermission();
    await pending;
  });

  it("marks done attention read when opening its session", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: "run-2" } },
    } as never);
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: null } },
    } as never);
    const item = store.getState().attention[0];

    await store.getState().openSession("s2");

    expect(store.getState().attention[0]).toMatchObject({
      id: item.id,
      read: true,
    });
  });

  it("keeps permission attention unread when opening its session", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");
    const pending = connection.requestPermission({
      sessionId: "s2",
      toolCall: { toolCallId: "t1", title: "写文件" },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });
    const item = store.getState().attention[0];

    await store.getState().openSession("s2");

    expect(store.getState().attention[0]).toMatchObject({
      id: item.id,
      read: false,
    });
    store.getState().rejectPermission();
    await pending;
  });

  it("clears read attention and keeps pending permissions", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s1");
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: "run-2" } },
    } as never);
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: null } },
    } as never);
    await store.getState().openSession("s2");
    const pending = connection.requestPermission({
      sessionId: "s2",
      toolCall: { toolCallId: "t1", title: "写文件" },
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
    });
    expect(store.getState().attention).toHaveLength(2);

    store.getState().clearReadAttention();

    expect(store.getState().attention).toEqual([
      expect.objectContaining({ kind: "permission" }),
    ]);
    store.getState().rejectPermission();
    await pending;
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
    ).value;
    expect(saved["c:\\"]).toBe("s2");

    await store.getState().archiveSession("s2");
    const cleared = JSON.parse(
      localStorage.getItem("zoder.lastSessions") ?? "{}",
    ).value;
    expect(cleared["c:\\"]).toBeUndefined();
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

  it("does not replace the active session view when regenerate finishes after a switch", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");
    connection.holdTruncate = true;

    const pending = store.getState().regenerate();
    await tick();
    await store.getState().openSession("s1");
    connection.releasePendingTruncate();
    await pending;

    expect(store.getState().currentId).toBe("s1");
    expect(
      store.getState().items.some(
        (item) => item.kind === "user" && item.text === "历史问题",
      ),
    ).toBe(false);
    expect(store.getState().status).not.toBe("streaming");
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
    store.setState({ currentId: "s2" });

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

  it("accumulates message usage per session", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();

    connection.emitCustom({
      sessionId: "s2",
      update: {
        sessionUpdate: "message_usage",
        messageId: "m1",
        usage: {
          inputTokens: 1200,
          outputTokens: 340,
          totalTokens: 1540,
          cacheReadTokens: 1000,
          cost: 0.0123,
          costSource: "estimated",
          elapsedMs: 4200,
          isCompaction: false,
        },
      },
    });

    const usage = store.getState().usageBySession.s2;
    expect(usage.session.cost).toBeCloseTo(0.0123);
    expect(usage.session.messages).toBe(1);
    expect(usage.turn.messages).toBe(1);
    expect(usage.session.cacheRead).toBe(1000);
    expect(usage.session.estimated).toBe(true);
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

  it("stores the backendInfo of the reconnect handshake", async () => {
    vi.useFakeTimers();
    const first = new FakeConnection();
    const second = new FakeConnection();
    second.initializeResult = {
      ...INITIALIZE_PAYLOAD,
      agentInfo: { name: "goose", version: "1.62.0" },
    };
    const store = makeReconnectStore(first, second);

    await store.getState().init();
    expect(store.getState().backendInfo).toEqual(INITIALIZE_PAYLOAD);

    first.emitClosed();
    await vi.advanceTimersByTimeAsync(1100);

    expect(store.getState().status).toBe("ready");
    expect(store.getState().backendInfo).toEqual(second.initializeResult);
    vi.useRealTimers();
  });

  it("does not store backendInfo from a superseded reconnect attempt", async () => {
    vi.useFakeTimers();
    try {
      const first = new FakeConnection();
      const second = new FakeConnection();
      second.initializeResult = {
        ...INITIALIZE_PAYLOAD,
        agentInfo: { name: "goose", version: "1.62.0" },
      };
      let releaseInitialize!: () => void;
      const handshake = new Promise<InitializeResponse>((resolve) => {
        releaseInitialize = () => resolve(second.initializeResult);
      });
      second.initialize = async () => {
        second.initializeCalls += 1;
        return handshake;
      };
      const store = makeReconnectStore(first, second);

      await store.getState().init();
      expect(store.getState().backendInfo).toEqual(INITIALIZE_PAYLOAD);

      first.emitClosed();
      await vi.advanceTimersByTimeAsync(1100);
      // The reconnect attempt has dialed and is parked inside `initialize`.
      expect(second.initializeCalls).toBe(1);

      // A session switch owns the connection now, so the pending handshake is
      // superseded: its payload must never reach `backendInfo`.
      await store.getState().openSession("s2");

      releaseInitialize();
      await vi.advanceTimersByTimeAsync(0);

      expect(store.getState().backendInfo).toEqual(INITIALIZE_PAYLOAD);
      expect(store.getState().backendInfo?.agentInfo?.version).toBe("1.61.1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends a message queued before the connection dropped", async () => {
    vi.useFakeTimers();
    const first = new FakeConnection();
    first.holdNext = true;
    const second = new FakeConnection();
    const store = makeReconnectStore(first, second);

    await store.getState().init();
    await store.getState().openSession("s2");

    const firstSend = store.getState().send("first");
    await vi.advanceTimersByTimeAsync(0);
    expect(first.prompts).toBe(1);
    await store.getState().send("queued before drop");
    expect(store.getState().queued).toBe(1);

    first.emitClosed();
    await vi.advanceTimersByTimeAsync(1100);
    await vi.advanceTimersByTimeAsync(0);

    expect(second.prompts).toBe(1);
    expect(second.lastPrompt).toEqual([
      { type: "text", text: "queued before drop" },
    ]);
    await firstSend;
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

describe("app store session branches", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  function replayWithIds(connection: FakeConnection) {
    connection.setReplay([
      {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "历史问题" },
        _meta: { goose: { messageId: "m1", created: 1 } },
      },
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "历史回答" },
        _meta: { goose: { messageId: "m2", created: 2 } },
      },
    ]);
  }

  it("forks a session at a message id and renames the branch", async () => {
    const connection = new FakeConnection();
    replayWithIds(connection);
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");
    const userItem = store.getState().items[0];
    expect(userItem).toMatchObject({ kind: "user", messageId: "m1" });

    await store.getState().forkFromMessage(userItem.id);

    expect(connection.forked).toEqual([["s2", "C:\\", "m1"]]);
    expect(connection.renamed).toEqual([["s9", "Two · 分支 1"]]);
    expect(branchSeed("s9")).toBe(1);
    expect(store.getState().currentId).toBe("s9");
    expect(store.getState().notice).toBe("已创建分支");
  });

  it("does not fork a session with an active run", async () => {
    const connection = new FakeConnection();
    replayWithIds(connection);
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");
    connection.emitUpdate("s2", {
      sessionUpdate: "session_info_update",
      _meta: { goose: { activeRunId: "run-1" } },
    } as never);

    await store.getState().forkFromMessage(store.getState().items[0].id);

    expect(connection.forked).toHaveLength(0);
  });

  it("reads branch parents from session meta", async () => {
    const connection = new FakeConnection();
    connection.sessionList = [
      { sessionId: "s1", cwd: "C:\\", title: "One" },
      { sessionId: "s2", cwd: "C:\\", title: "Two" },
      {
        sessionId: "s9",
        cwd: "C:\\",
        title: "Two · 分支 1",
        _meta: { parentSessionId: "s2" },
      },
    ];
    const store = makeStore(connection);
    await store.getState().init();

    expect(branchParentId(store.getState().sessions[2])).toBe("s2");
    expect(branchParentId(store.getState().sessions[1])).toBeUndefined();
  });

  it("picks the first free branch number", () => {
    const sessions = [
      { sessionId: "s2", title: "Two" },
      {
        sessionId: "s8",
        title: "Two · 分支 1",
        _meta: { parentSessionId: "s2" },
      },
      {
        sessionId: "s10",
        title: "Two · 分支 3",
        _meta: { parentSessionId: "s2" },
      },
    ] as unknown as SessionInfo[];

    expect(nextBranchName("Two", sessions, "s2", "s9")).toBe("Two · 分支 2");
  });
});

describe("app store prompt message ids", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("attaches the prompt message id returned by the agent", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().newSession();

    await store.getState().send("你好");

    expect(store.getState().items[0]).toMatchObject({
      kind: "user",
      text: "你好",
      messageId: "prompt-1",
    });
  });
});

describe("app store tool permissions", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("lists tools and saves permission changes", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().newSession();

    const tools = await store.getState().listTools("s3");
    expect(tools).toEqual([
      expect.objectContaining({ name: "shell", permission: "ask_before" }),
    ]);

    await store.getState().setToolPermissions([
      { toolName: "shell", permission: "never_allow" },
    ]);

    expect(connection.permissionUpdates).toEqual([
      [{ toolName: "shell", permission: "never_allow" }],
    ]);
    expect(store.getState().notice).toBe("工具权限已更新");
  });
  it("lists agent mentions through the connection", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();

    const agents = await store.getState().listAgentMentions({
      cwd: "C:\\",
      sessionId: "s1",
    });

    expect(agents).toEqual([
      expect.objectContaining({ name: "reviewer", mention: "@reviewer" }),
    ]);
    expect(connection.agentMentionQueries).toEqual([
      { cwd: "C:\\", sessionId: "s1" },
    ]);
  });
});

describe("app store context report", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("loads the report and keeps the last one when a refresh fails", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().newSession();

    await store.getState().loadContextReport("s3");
    expect(store.getState().contextReport).toMatchObject({ totalTokens: 1200 });

    connection.failContextReport = true;
    await store.getState().loadContextReport("s3");
    expect(store.getState().contextReport).toMatchObject({ totalTokens: 1200 });
  });

  it("drops usage sized for the previous model", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().newSession();
    await store.getState().loadContextReport("s3");
    store.setState({ usage: { used: 10, size: 100 } });

    await store.getState().setModel("other-model");

    expect(store.getState().usage).toBeNull();
    expect(store.getState().contextReport).toBeNull();
  });
});

describe("app store elicitations", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("shows an elicitation for the current session and answers it", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const pending = connection.emitElicitation({
      mode: "form",
      sessionId: "s2",
      message: "Pick a name",
      requestedSchema: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
      },
    });

    expect(store.getState().elicitation).toMatchObject({
      sessionId: "s2",
      request: { message: "Pick a name" },
    });
    expect(
      store.getState().attention.find((item) => item.kind === "elicitation"),
    ).toMatchObject({ sessionId: "s2" });

    await store.getState().answerElicitation({ name: "ok" });

    await expect(pending).resolves.toEqual({
      action: "accept",
      content: { name: "ok" },
    });
    expect(store.getState().elicitation).toBeNull();
    expect(
      store.getState().attention.some((item) => item.kind === "elicitation"),
    ).toBe(false);
  });

  it("cancels a pending elicitation when the turn is cancelled", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const pending = connection.emitElicitation({
      mode: "form",
      sessionId: "s2",
      message: "Pick a name",
      requestedSchema: { type: "object", properties: {} },
    });
    expect(store.getState().elicitation).not.toBeNull();

    await store.getState().cancel();

    expect(store.getState().elicitation).toBeNull();
    expect(
      store.getState().attention.some((item) => item.kind === "elicitation"),
    ).toBe(false);
    await expect(pending).resolves.toEqual({ action: "cancel" });
  });

  it("holds an elicitation for another session until it is opened", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const pending = connection.emitElicitation({
      mode: "form",
      sessionId: "s1",
      message: "Pick a name",
      requestedSchema: { type: "object", properties: {} },
    });

    expect(store.getState().elicitation).toBeNull();
    expect(
      store.getState().attention.find((item) => item.kind === "elicitation"),
    ).toMatchObject({ sessionId: "s1" });

    await store.getState().openSession("s1");
    expect(store.getState().elicitation).toMatchObject({ sessionId: "s1" });
    expect(
      store.getState().attention.find((item) => item.kind === "elicitation")
        ?.read,
    ).toBe(false);

    await store.getState().declineElicitation();
    await expect(pending).resolves.toEqual({ action: "decline" });
    expect(store.getState().elicitation).toBeNull();
    expect(
      store.getState().attention.some((item) => item.kind === "elicitation"),
    ).toBe(false);
  });
});

describe("app store oauth prompts", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("raises an OAuth prompt from a failed tool output", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    connection.emitUpdate("s2", {
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: "failed",
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text: "OAuth authorization for github timed out. Open this URL manually if the browser does not open: https://github.com/login/oauth/authorize?client_id=z",
          },
        },
      ],
    } as never);

    expect(store.getState().oauth).toEqual({
      url: "https://github.com/login/oauth/authorize?client_id=z",
    });
  });

  it("raises an OAuth prompt from status notices and dismisses it", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();

    connection.emitCustom({
      update: {
        sessionUpdate: "status_message",
        status: {
          type: "notice",
          message:
            "[OAuth: github] authorize at https://github.com/login/oauth/authorize?client_id=x",
        },
      },
    });

    expect(store.getState().oauth).toEqual({
      url: "https://github.com/login/oauth/authorize?client_id=x",
    });

    store.getState().dismissOAuth();
    expect(store.getState().oauth).toBeNull();
  });
});

describe("app store per-backend MCP configuration", () => {
  /** Local stdio + http entries: command, args, env and an HTTP header. */
  const LOCAL_SERVERS: McpServerConfig[] = [
    {
      name: "filesystem",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "C:/work/secret-project"],
      url: "",
      headers: {},
      env: { GITHUB_TOKEN: "local-secret" },
    },
    {
      name: "remote",
      transport: "http",
      command: "",
      args: [],
      url: "https://mcp.example.com/acp",
      headers: { Authorization: "Bearer local-secret" },
      env: {},
    },
  ];

  const BUNDLED_PAYLOAD = [
    {
      name: "filesystem",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "C:/work/secret-project"],
      env: [{ name: "GITHUB_TOKEN", value: "local-secret" }],
    },
    {
      type: "http",
      name: "remote",
      url: "https://mcp.example.com/acp",
      headers: [{ name: "Authorization", value: "Bearer local-secret" }],
    },
  ];

  function expectNoLocalLeak(payload: unknown[]) {
    // Scan the captured payload first, so the check still discriminates if the
    // emptiness assertion below ever stops covering the leak on its own.
    const wire = JSON.stringify(payload);
    expect(wire).not.toContain("npx");
    expect(wire).not.toContain("local-secret");
    expect(wire).not.toContain("Authorization");
    expect(wire).not.toContain("secret-project");
    expect(wire).not.toContain("mcp.example.com");
    expect(payload).toEqual([]);
  }

  beforeEach(() => {
    localStorage.clear();
    saveMcpServers(LOCAL_SERVERS);
  });

  it("keeps sending local servers to new sessions on the bundled backend", async () => {
    const connection = new FakeConnection();
    const store = makeScopedStore(connection, "bundled", "bundled");

    await store.getState().init();
    await store.getState().newSession();

    expect(connection.createdServers).toEqual(BUNDLED_PAYLOAD);
  });

  it("keeps sending local servers when the bundled backend loads a session", async () => {
    const connection = new FakeConnection();
    const store = makeScopedStore(connection, "bundled", "bundled");

    await store.getState().init();
    await store.getState().openSession("s2");

    expect(connection.loadedServers).toEqual(BUNDLED_PAYLOAD);
  });

  it("sends no local servers when an external backend creates a session", async () => {
    const connection = new FakeConnection();
    const store = makeScopedStore(connection, "ext-stdio-1");

    await store.getState().init();
    await store.getState().newSession();

    expectNoLocalLeak(connection.createdServers);
  });

  it("sends no local servers when an external backend opens a session", async () => {
    const connection = new FakeConnection();
    const store = makeScopedStore(connection, "ext-ssh-1", "ssh");

    await store.getState().init();
    await store.getState().openSession("s2");

    expect(connection.loads).toBe(1);
    expectNoLocalLeak(connection.loadedServers);
  });

  it("sends no local servers when an external backend loads items", async () => {
    const connection = new FakeConnection();
    const store = makeScopedStore(connection, "ext-ws-1", "websocket");

    await store.getState().init();
    await store.getState().loadSessionItems("s1");

    expect(connection.loads).toBe(1);
    expectNoLocalLeak(connection.loadedServers);
  });

  it("sends no local servers when an external backend reloads after reconnect", async () => {
    vi.useFakeTimers();
    try {
      const first = new FakeConnection();
      const second = new FakeConnection();
      let calls = 0;
      const store = createAppStore(
        async () => (calls++ === 0 ? first : second),
        {
          acpUrl: "ws://127.0.0.1:1/acp",
          token: "token",
          cwd: "C:\\",
          backendId: "ext-stdio-2",
          backendKind: "stdio",
        },
      );

      await store.getState().init();
      await store.getState().openSession("s2");
      expect(second.loads).toBe(0);

      first.emitClosed();
      await vi.advanceTimersByTimeAsync(1100);

      expect(store.getState().status).toBe("ready");
      expect(second.loads).toBe(1);
      expectNoLocalLeak(second.loadedServers);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("app store workspace scope", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("tracks backend fields from bootstrap", async () => {
    const connection = new FakeConnection();
    const store = createAppStore(async () => connection, {
      acpUrl: "ws://127.0.0.1:1/acp",
      token: "token",
      cwd: "C:\\",
      backendId: "ssh-dev",
      backendKind: "ssh",
      workspaceScope: "remote",
    });

    await store.getState().init();

    expect(store.getState().workspaceScope).toBe("remote");
  });

  it("defaults workspaceScope to local when absent", async () => {
    const connection = new FakeConnection();
    const store = createAppStore(async () => connection, {
      acpUrl: "ws://127.0.0.1:1/acp",
      token: "token",
      cwd: "C:\\",
    });

    await store.getState().init();

    expect(store.getState().workspaceScope).toBe("local");
  });

  it("enterScope updates workspace and scope", async () => {
    const connection = new FakeConnection();
    const store = createAppStore(async () => connection, {
      acpUrl: "ws://127.0.0.1:1/acp",
      token: "token",
      cwd: "C:\\",
    });

    await store.getState().init();
    expect(store.getState().workspace).toBe("C:\\");
    expect(store.getState().workspaceScope).toBe("local");

    await store.getState().enterScope("remote", "/srv/app");

    expect(store.getState().workspace).toBe("/srv/app");
    expect(store.getState().workspaceScope).toBe("remote");
    expect(store.getState().currentId).toBeNull();
    expect(store.getState().items).toEqual([]);
  });

  it("switch_workspace_preserves_remote_path_case", async () => {
    const connection = new FakeConnection();
    const store = createAppStore(async () => connection, {
      acpUrl: "ws://127.0.0.1:1/acp",
      token: "token",
      cwd: "C:\\",
      backendId: "ssh-dev",
      backendKind: "ssh",
      workspaceScope: "remote",
    });

    await store.getState().init();
    await store.getState().setWorkspace("/Home/User/Project");

    expect(store.getState().workspace).toBe("/Home/User/Project");
  });

  it("switch_workspace_preserves_remote_path_slashes", async () => {
    const connection = new FakeConnection();
    const store = createAppStore(async () => connection, {
      acpUrl: "ws://127.0.0.1:1/acp",
      token: "token",
      cwd: "C:\\",
      backendId: "ssh-dev",
      backendKind: "ssh",
      workspaceScope: "remote",
    });

    await store.getState().init();
    await store.getState().setWorkspace("/srv/app/project");

    expect(store.getState().workspace).toBe("/srv/app/project");
  });

  it("cancel_running_clears_current_scope_session", async () => {
    const connection = new FakeConnection();
    connection.holdNext = true;
    const store = createAppStore(async () => connection, {
      acpUrl: "ws://127.0.0.1:1/acp",
      token: "token",
      cwd: "C:\\",
      backendId: "ssh-dev",
      backendKind: "ssh",
      workspaceScope: "remote",
    });

    await store.getState().init();
    await store.getState().openSession("s2");

    const first = store.getState().send("first");
    await vi.waitFor(() => expect(connection.prompts).toBe(1));

    await store.getState().cancel();

    expect(store.getState().status).toBe("ready");
    expect(store.getState().running).toEqual([]);

    connection.releasePendingPrompt();
    await first;
  });

  it("restore_recent_workspace_uses_correct_scope", async () => {
    localStorage.clear();
    const connection = new FakeConnection();
    connection.sessionList = [
      { sessionId: "s1", cwd: "/Home/User/ProjectA", title: "One" },
      { sessionId: "s2", cwd: "/Home/User/ProjectB", title: "Two" },
    ];
    const store = createAppStore(async () => connection, {
      acpUrl: "ws://127.0.0.1:1/acp",
      token: "token",
      cwd: "/Home/User/ProjectB",
      backendId: "ssh-dev",
      backendKind: "ssh",
      workspaceScope: "remote",
    });

    await store.getState().init();
    await store.getState().openSession("s2");

    const raw = JSON.parse(
      localStorage.getItem("zoder.lastSessions:ssh-dev") ?? "{}",
    ).value;
    expect(raw).toBeDefined();
    const keys = Object.keys(raw);
    expect(keys.length).toBe(1);
    expect(raw[keys[0] as string]).toBe("s2");
    expect(keys[0]).toBe("/Home/User/ProjectB");
    localStorage.clear();
  });
});

describe("app store active-session view patches", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("ignores view patches for an inactive session", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");

    const before = store.getState();
    expect(before.currentId).toBe("s2");
    const itemsBefore = before.items;

    before.patchActiveSession("s1", { status: "streaming" });
    before.patchActiveSession("s1", { items: [] });
    before.patchActiveSession("s1", () => ({ notice: "ignored" }));

    expect(store.getState().status).toBe(before.status);
    expect(store.getState().items).toBe(itemsBefore);
    expect(store.getState().notice).toBe(before.notice);
  });

  it("applies view patches for the active session", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");
    const sessionId = store.getState().currentId as string;
    const items = store.getState().items;

    store.getState().patchActiveSession(sessionId, {
      status: "streaming",
      items: [...items, { kind: "notice", id: "notice-1", text: "排队" }],
    });

    expect(store.getState().status).toBe("streaming");
    expect(store.getState().items).toHaveLength(items.length + 1);
    expect(store.getState().items[items.length]).toMatchObject({
      kind: "notice",
      text: "排队",
    });
  });

  it("gives the updater form the current state", async () => {
    const connection = new FakeConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().openSession("s2");
    const sessionId = store.getState().currentId as string;
    const items = store.getState().items;
    const seen: AppState[] = [];

    store.getState().patchActiveSession(sessionId, (state) => {
      seen.push(state);
      return { notice: `${state.currentId}:${state.items.length}` };
    });

    expect(seen).toHaveLength(1);
    expect(seen[0].items).toBe(items);
    expect(seen[0].currentId).toBe("s2");
    expect(store.getState().notice).toBe(`s2:${items.length}`);
  });
});
