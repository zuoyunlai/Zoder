import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  PromptResponse,
  SessionNotification,
} from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import type { Bootstrap } from "../bootstrap";
import { setFeatureEnabled } from "../features";

const invokeMock = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
);

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: invokeMock,
}));

import { createAppStore } from "./store";

class PoolConnection implements AcpConnection {
  prompts: Array<{ sessionId: string; text: string }> = [];
  newSessionCalls: Array<{
    cwd?: string;
    mcpServers?: unknown;
    recipeId?: string;
    threadId?: string;
  }> = [];
  closed = false;
  sessions = 0;
  sessionList: Array<Record<string, unknown>> = [];
  private updateHandler = (_notification: SessionNotification) => {};
  private permissionHandler:
    | ((request: unknown) => Promise<unknown>)
    | undefined;
  private elicitationHandler:
    | ((
        request: CreateElicitationRequest,
      ) => Promise<CreateElicitationResponse>)
    | undefined;
  private customHandler: ((params: unknown) => void) | undefined;
  private closeHandlers: Array<() => void> = [];

  constructor(
    readonly backendId: string,
    readonly fixedSessionId?: string,
  ) {}

  emit(sessionId: string, text: string) {
    this.updateHandler({
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      },
    });
  }

  emitRun(sessionId: string, runId: string | null) {
    this.updateHandler({
      sessionId,
      update: {
        sessionUpdate: "session_info_update",
        _meta: { goose: { activeRunId: runId } },
      },
    } as SessionNotification);
  }

  requestPermission(sessionId: string) {
    return this.permissionHandler?.({
      sessionId,
      toolCall: { title: "Edit", kind: "edit" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });
  }

  emitCustom(params: unknown) {
    this.customHandler?.(params);
  }

  requestElicitation(sessionId: string) {
    return this.elicitationHandler?.({
      sessionId,
      mode: "form",
      message: "Need details",
      requestedSchema: { type: "object", properties: {} },
    } as CreateElicitationRequest);
  }

  disconnect() {
    this.closed = true;
    for (const handler of [...this.closeHandlers]) handler();
  }

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return { sessions: this.sessionList } as never;
  }
  async newSession(
    cwd?: string,
    mcpServers?: unknown,
    recipeId?: string,
    threadId?: string,
  ) {
    this.newSessionCalls.push({ cwd, mcpServers, recipeId, threadId });
    this.sessions += 1;
    return {
      sessionId:
        this.fixedSessionId ?? `${this.backendId}-session-${this.sessions}`,
    } as never;
  }
  async loadSession() {
    return {} as never;
  }
  async forkSession() {
    return {
      sessionId: this.fixedSessionId ?? `${this.backendId}-side`,
    } as never;
  }
  async prompt(sessionId: string, content: unknown): Promise<PromptResponse> {
    const text = Array.isArray(content)
      ? (content as Array<{ text?: string }>)
          .map((block) => block.text ?? "")
          .join("")
      : String(content);
    this.prompts.push({ sessionId, text });
    return { stopReason: "end_turn" } as PromptResponse;
  }
  async cancel() {}
  async setMode() {
    return {};
  }
  async setConfigOption() {
    return { configOptions: [] };
  }
  async deleteSession() {
    return {};
  }
  onSessionUpdate(handler: (notification: SessionNotification) => void) {
    this.updateHandler = handler;
  }
  onPermissionRequest(handler: (request: unknown) => Promise<unknown>) {
    this.permissionHandler = handler;
  }
  onElicitationRequest(
    handler: (
      request: CreateElicitationRequest,
    ) => Promise<CreateElicitationResponse>,
  ) {
    this.elicitationHandler = handler;
  }
  onCustomNotification(handler: (params: unknown) => void) {
    this.customHandler = handler;
  }
  onClosed(handler: () => void) {
    this.closeHandlers.push(handler);
  }
  close() {
    this.disconnect();
  }
}

function bootFor(id: string): Bootstrap {
  return {
    acpUrl: `ws://${id}/acp`,
    token: `${id}-token`,
    cwd: "C:\\work",
    backendId: id,
    backendKind: "stdio",
    workspaceScope: "local",
    generation: 1,
    incarnation: 1,
    liveness: "live",
  };
}

describe("multi-backend active switch", () => {
  let activeId: string;
  let defaultId: string;
  let threads: Array<Record<string, unknown>>;

  beforeEach(() => {
    window.localStorage.clear();
    setFeatureEnabled("MultiBackend", true);
    activeId = "alpha";
    defaultId = "alpha";
    threads = [];
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (...callArgs: unknown[]) => {
      const command = String(callArgs[0]);
      const args = callArgs[1] as Record<string, unknown> | undefined;
      switch (command) {
        case "backend_list":
          return { version: 1, activeId: defaultId, profiles: [] };
        case "backend_set_default":
          defaultId = String(args?.id ?? defaultId);
          return { version: 1, activeId: defaultId, profiles: [] };
        case "backend_select":
          activeId = String(args?.id ?? activeId);
          defaultId = activeId;
          return { version: 1, activeId, profiles: [] };
        case "thread_list":
          return { version: 1, threads };
        case "thread_upsert": {
          const thread = args?.thread as Record<string, unknown>;
          threads = threads.filter((item) => item.threadId !== thread.threadId);
          threads.push(thread);
          return { version: 1, threads };
        }
        case "mcp_registry_list":
          return { version: 1, entries: [] };
        case "mcp_grants_list":
          return { version: 1, grants: [] };
        case "zoder_stub_sync":
          return null;
        default:
          return undefined;
      }
    });
  });

  afterEach(() => {
    setFeatureEnabled("MultiBackend", false);
    setFeatureEnabled("SharedLibrary", false);
  });

  it("switches a handoff target without closing the previous backend connection", async () => {
    const alpha = new PoolConnection("alpha");
    const beta = new PoolConnection("beta");
    const usageByBackend = {
      alpha: {
        totals: { total: 11, cost: 0, costKnown: false },
        hasData: true,
      } as never,
    };
    const store = createAppStore(
      async () => (activeId === "alpha" ? alpha : beta),
      async () => bootFor(activeId),
    );
    await store.getState().init();
    store.setState({
      currentId: "alpha-session-1",
      currentThreadId: "source-thread",
      sessions: [
        {
          sessionId: "alpha-session-1",
          cwd: "C:\\work",
          title: "Source thread",
        } as never,
      ],
      items: [
        { kind: "user", id: "u1", text: "carry this over" },
        { kind: "assistant", id: "a1", text: "done" },
      ],
      usageByBackend,
    });

    store.getState().openHandoffPreview({
      backendId: "beta",
      backendName: "Beta",
      targets: [
        { backendId: "alpha", backendName: "Alpha" },
        { backendId: "beta", backendName: "Beta" },
      ],
    });
    await store.getState().confirmHandoff();

    expect(activeId).toBe("beta");
    expect(alpha.closed).toBe(false);
    expect(beta.prompts).toHaveLength(1);
    expect(beta.prompts[0].text).toContain("carry this over");
    expect(store.getState().currentId).toBe("beta-session-1");
    expect(store.getState().usageByBackend).toBe(usageByBackend);
    const upsert = invokeMock.mock.calls.find(([command]) => command === "thread_upsert");
    const thread = (upsert?.[1] as { thread: Record<string, unknown> } | undefined)?.thread;
    expect(thread?.backendId).toBe("beta");
    expect(thread?.handoff).toEqual({
      lossy: true,
      sourceThreadId: "source-thread",
      sourceTitle: "Source thread",
    });
  });

  it("creates a new session on the selected default backend without closing pooled connections", async () => {
    const alpha = new PoolConnection("alpha");
    const beta = new PoolConnection("beta");
    const store = createAppStore(
      async () => (activeId === "alpha" ? alpha : beta),
      async () => bootFor(activeId),
    );
    await store.getState().init();
    expect(store.getState().currentId).toBeNull();
    defaultId = "beta";

    await store.getState().newSession();

    expect(activeId).toBe("beta");
    expect(alpha.closed).toBe(false);
    expect(beta.sessions).toBe(1);
    expect(store.getState().currentId).toBe("beta-session-1");
    const upsert = invokeMock.mock.calls.find(([command]) => command === "thread_upsert");
    const thread = (upsert?.[1] as { thread: Record<string, unknown> } | undefined)?.thread;
    expect(thread?.backendId).toBe("beta");
  });

  it("isolates an inactive backend close and session updates from the active view", async () => {
    const alpha = new PoolConnection("alpha");
    const beta = new PoolConnection("beta");
    const store = createAppStore(
      async () => (activeId === "alpha" ? alpha : beta),
      async () => bootFor(activeId),
    );
    await store.getState().init();
    store.setState({
      currentId: "alpha-session-1",
      currentThreadId: "source-thread",
      sessions: [
        {
          sessionId: "alpha-session-1",
          cwd: "C:\\work",
          title: "Source thread",
        } as never,
      ],
      items: [{ kind: "user", id: "u1", text: "carry this over" }],
    });
    store.getState().openHandoffPreview({
      backendId: "beta",
      backendName: "Beta",
    });
    await store.getState().confirmHandoff();
    expect(activeId).toBe("beta");
    expect(alpha.closed).toBe(false);

    store.setState({
      currentId: "beta-session-1",
      status: "streaming",
      items: [{ kind: "assistant", id: "beta-item", text: "alive" }],
    });
    beta.requestPermission("beta-session-1");
    expect(store.getState().permission).not.toBeNull();

    // A colliding session id from the inactive backend must go to its own
    // thread snapshot, never into the active transcript.
    alpha.emit("beta-session-1", "from alpha");
    const texts = () =>
      store
        .getState()
        .items.map((item) => ("text" in item ? item.text : ""))
        .join("\n");
    expect(texts()).not.toContain("from alpha");
    expect(texts()).toContain("alive");

    alpha.disconnect();
    expect(
      store
        .getState()
        .items.some(
          (item) => "text" in item && (item.text ?? "").includes("连接已断开"),
        ),
    ).toBe(false);
    expect(store.getState().status).toBe("streaming");
    expect(store.getState().permission).not.toBeNull();
    expect(beta.closed).toBe(false);

    beta.emit("beta-session-1", "from beta");
    expect(texts()).toContain("from beta");
  });

  it("activates another backend's attention item by switching to its owner", async () => {
    const alpha = new PoolConnection("alpha");
    const beta = new PoolConnection("beta");
    alpha.sessionList = [
      {
        sessionId: "alpha-session-1",
        cwd: "C:\\work",
        title: "Alpha session",
      },
    ];
    const store = createAppStore(
      async () => (activeId === "alpha" ? alpha : beta),
      async () => bootFor(activeId),
    );
    await store.getState().init();
    alpha.emitRun("alpha-session-1", "run-1");
    alpha.emitRun("alpha-session-1", null);
    const item = store.getState().attention.find(
      (entry) => entry.backendId === "alpha",
    );
    expect(item).toBeTruthy();

    await store.getState().newSession(undefined, undefined, "beta");
    expect(activeId).toBe("beta");
    await store.getState().activateAttention(item!.id);

    expect(activeId).toBe("alpha");
    expect(alpha.closed).toBe(false);
    expect(store.getState().currentId).toBe("alpha-session-1");
  });

  it("does not reuse another backend's snapshot or usage for a colliding session id", async () => {
    const alpha = new PoolConnection("alpha", "shared-session");
    const beta = new PoolConnection("beta", "shared-session");
    alpha.sessionList = [
      { sessionId: "shared-session", cwd: "C:\\work", title: "Alpha shared" },
      { sessionId: "other-session", cwd: "C:\\work", title: "Alpha other" },
    ];
    const store = createAppStore(
      async () => (activeId === "alpha" ? alpha : beta),
      async () => bootFor(activeId),
    );
    await store.getState().init();
    await store.getState().openSession("shared-session");
    alpha.emit("shared-session", "alpha secret");
    alpha.emitCustom({
      sessionId: "shared-session",
      update: {
        sessionUpdate: "message_usage",
        usage: { inputTokens: 7, totalTokens: 10 },
      },
    });
    expect(
      store.getState().usageBySession["shared-session"]?.session.total,
    ).toBe(10);
    // Leaving the session stores its snapshot under the alpha thread id.
    await store.getState().openSession("other-session");

    await store.getState().newSession(undefined, undefined, "beta");
    expect(activeId).toBe("beta");
    expect(store.getState().currentId).toBe("shared-session");
    expect(
      store.getState().usageBySession["shared-session"],
    ).toBeUndefined();

    await store.getState().openSession("shared-session");
    const texts = store
      .getState()
      .items.map((item) => ("text" in item ? item.text : ""))
      .join("\n");
    expect(texts).not.toContain("alpha secret");
  });

  it("keeps inactive backend message usage out of the active session view", async () => {
    const alpha = new PoolConnection("alpha", "shared-session");
    const beta = new PoolConnection("beta", "shared-session");
    const store = createAppStore(
      async () => (activeId === "alpha" ? alpha : beta),
      async () => bootFor(activeId),
    );
    await store.getState().init();
    store.setState({
      currentId: "shared-session",
      currentThreadId: "source-thread",
      sessions: [
        {
          sessionId: "shared-session",
          cwd: "C:\\work",
          title: "Source thread",
        } as never,
      ],
      items: [{ kind: "user", id: "u1", text: "carry this over" }],
    });
    store.getState().openHandoffPreview({
      backendId: "beta",
      backendName: "Beta",
    });
    await store.getState().confirmHandoff();
    expect(activeId).toBe("beta");

    beta.emitCustom({
      sessionId: "shared-session",
      update: {
        sessionUpdate: "message_usage",
        usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
      },
    });
    expect(store.getState().usageBySession["shared-session"]?.session.total).toBe(
      10,
    );
    expect(store.getState().usageByBackend.beta?.totals.total).toBe(10);

    alpha.emitCustom({
      sessionId: "shared-session",
      update: {
        sessionUpdate: "message_usage",
        usage: { inputTokens: 99, totalTokens: 99 },
      },
    });
    expect(store.getState().usageBySession["shared-session"]?.session.total).toBe(
      10,
    );
    expect(store.getState().usageByBackend.alpha?.totals.total).toBe(99);
  });

  it("isolates running state and wake idleness for colliding session ids", async () => {
    const alpha = new PoolConnection("alpha", "shared-session");
    const beta = new PoolConnection("beta", "shared-session");
    const store = createAppStore(
      async () => (activeId === "alpha" ? alpha : beta),
      async () => bootFor(activeId),
    );
    await store.getState().init();
    store.setState({
      currentId: "shared-session",
      currentThreadId: "alpha-thread",
      sessions: [
        {
          sessionId: "shared-session",
          cwd: "C:\\work",
          title: "Alpha thread",
        } as never,
      ],
      items: [{ kind: "user", id: "u1", text: "hello" }],
    });
    store.getState().openHandoffPreview({
      backendId: "beta",
      backendName: "Beta",
    });
    await store.getState().confirmHandoff();
    expect(activeId).toBe("beta");
    expect(store.getState().currentId).toBe("shared-session");

    alpha.emitRun("shared-session", "alpha-run");
    expect(store.getState().running).toEqual([]);
    beta.emitRun("shared-session", "beta-run");
    expect(store.getState().running).toEqual(["shared-session"]);
    alpha.emitRun("shared-session", null);
    expect(store.getState().running).toEqual(["shared-session"]);

    const baseImplementation = invokeMock.getMockImplementation();
    invokeMock.mockImplementation(async (...callArgs: unknown[]) => {
      const command = String(callArgs[0]);
      if (command === "orchestration_claim_wake") {
        const input = callArgs[1] as { messageId: string; mode: string };
        return {
          messageId: input.messageId,
          parentThreadId: "alpha-thread",
          kind: "wake",
          body: "alpha wake",
          deliveryState: `claimed:${input.mode}`,
        };
      }
      if (command === "orchestration_ack_wake") {
        return { messageId: "w-alpha", deliveryState: "delivered" };
      }
      return baseImplementation?.(...callArgs);
    });
    await store.getState().deliverDelegationWakes(
      [
        {
          messageId: "w-alpha",
          parentThreadId: "alpha-thread",
          kind: "wake",
          body: "alpha wake",
          deliveryState: "pending",
        },
      ],
      [
        {
          threadId: "alpha-thread",
          backendId: "alpha",
          title: "Alpha thread",
          acpSessionId: "shared-session",
        },
      ],
    );
    expect(alpha.prompts).toEqual([
      { sessionId: "shared-session", text: "alpha wake" },
    ]);
    expect(
      invokeMock.mock.calls.filter(
        ([command]) => command === "orchestration_claim_wake",
      )[0]?.[1],
    ).toEqual({ messageId: "w-alpha", mode: "prompt" });

    beta.emitRun("shared-session", null);
    expect(store.getState().running).toEqual([]);
  });

  it("resolves delegated child MCP grants for the target host and workspace", async () => {
    setFeatureEnabled("SharedLibrary", true);
    const alpha = new PoolConnection("alpha");
    const beta = new PoolConnection("beta", "beta-child-session");
    const betaBoot: Bootstrap = {
      ...bootFor("beta"),
      backendKind: "websocket",
      acpUrl: "ws://beta/acp",
    };
    const baseImplementation = invokeMock.getMockImplementation();
    invokeMock.mockImplementation(async (...callArgs: unknown[]) => {
      const command = String(callArgs[0]);
      switch (command) {
        case "backend_runtime_ensure":
          return betaBoot;
        case "mcp_registry_list":
          return {
            version: 1,
            entries: [
              {
                serverId: "beta-mcp",
                hostId: "beta",
                name: "Beta MCP",
                transport: "stdio",
                command: "node",
                args: ["server.js"],
                cwd: "",
                url: "",
                envNames: [],
                headerNames: [],
                workspaceOverrides: [],
                status: "ok",
                oauth: false,
                source: "manual",
              },
              {
                serverId: "local-mcp",
                hostId: "local",
                name: "Local MCP",
                transport: "stdio",
                command: "node",
                args: ["local.js"],
                cwd: "",
                url: "",
                envNames: [],
                headerNames: [],
                workspaceOverrides: [],
                status: "ok",
                oauth: false,
                source: "manual",
              },
            ],
          };
        case "mcp_grants_list":
          return {
            version: 1,
            grants: [
              {
                grantId: "g-beta",
                hostId: "beta",
                backendId: "beta",
                workspaceId: "C:\\child-work",
                serverId: "beta-mcp",
                trustedHash: "h",
                state: "on",
              },
              {
                grantId: "g-local",
                hostId: "local",
                backendId: "beta",
                workspaceId: "C:\\child-work",
                serverId: "local-mcp",
                trustedHash: "h",
                state: "on",
              },
            ],
          };
        case "orchestration_claim_dispatch":
          return {
            dispatchId: "d1",
            taskId: "t1",
            backendId: "beta",
            threadId: "c1",
            attempt: 1,
            deliveryState: "claimed",
            deliveryAttempts: 1,
          };
        case "orchestration_ack_dispatch":
          return { dispatchId: "d1", deliveryState: "delivered" };
        case "thread_upsert":
          return { version: 1, threads: [] };
        default:
          return baseImplementation?.(...callArgs);
      }
    });
    const store = createAppStore(
      async (boot) => (boot?.backendId === "beta" ? beta : alpha),
      async () => bootFor("alpha"),
    );
    await store.getState().init();
    store.setState({ workspace: "C:\\work" });
    const childThread = {
      threadId: "c1",
      backendId: "beta",
      workspace: "C:\\child-work",
      workspaceScope: "local" as const,
      hostId: "beta",
      title: "Delegated work",
      relation: "delegated" as const,
      parentThreadId: "p1",
      createdAt: "1",
      updatedAt: "1",
    };

    await store.getState().deliverDelegationDispatches(
      [
        {
          taskId: "t1",
          status: "dispatched",
          spec: "do work",
          currentDispatchId: "d1",
        },
      ],
      [
        {
          dispatchId: "d1",
          taskId: "t1",
          backendId: "beta",
          threadId: "c1",
          attempt: 1,
          deliveryState: "pending",
        },
      ],
      [childThread],
    );

    expect(beta.newSessionCalls).toHaveLength(1);
    expect(beta.newSessionCalls[0]).toEqual({
      cwd: "C:\\child-work",
      recipeId: undefined,
      threadId: "c1",
      mcpServers: [
        {
          name: "Beta MCP",
          command: "node",
          args: ["server.js"],
          env: [],
        },
      ],
    });
    expect(beta.prompts).toEqual([
      {
        sessionId: "beta-child-session",
        text: "[Zoder delegation task t1, dispatch d1; call worker_done with these IDs when done]\ndo work",
      },
    ]);
  });

  it("fails closed for bundled MCP when grant resolution errors under SharedLibrary", async () => {
    setFeatureEnabled("SharedLibrary", true);
    localStorage.setItem(
      "zoder.mcpServers",
      JSON.stringify([
        { name: "fs", command: "npx", args: ["-y", "server"], env: {} },
      ]),
    );
    const baseImplementation = invokeMock.getMockImplementation();
    invokeMock.mockImplementation(async (...callArgs: unknown[]) => {
      if (String(callArgs[0]) === "mcp_registry_list") {
        throw new Error("registry unavailable");
      }
      return baseImplementation?.(...callArgs);
    });
    const bundled = new PoolConnection("bundled");
    const store = createAppStore(
      async () => bundled,
      async () => bootFor("bundled"),
    );
    await store.getState().init();
    store.setState({ workspace: "C:\\work" });

    await store.getState().newSession();

    expect(bundled.newSessionCalls[0]?.mcpServers).toEqual([]);
  });

  it("keeps background status notices and OAuth out of the active session", async () => {
    const alpha = new PoolConnection("alpha");
    const store = createAppStore(
      async () => alpha,
      async () => bootFor("alpha"),
    );
    await store.getState().init();
    store.setState({
      currentId: "current-session",
      currentThreadId: "current-thread",
      sessions: [
        {
          sessionId: "current-session",
          cwd: "C:\\work",
          title: "Current",
        } as never,
      ],
      workspace: "C:\\work",
      workspaceScope: "local",
      notice: null,
      oauth: null,
      items: [],
    });

    alpha.emitCustom({
      sessionId: "background-session",
      update: {
        sessionUpdate: "status_message",
        status: {
          type: "notice",
          message:
            "[OAuth: github] authorize at https://github.com/login/oauth/authorize?client_id=bg",
        },
      },
    });
    expect(store.getState().notice).toBeNull();
    expect(store.getState().oauth).toBeNull();

    alpha.emitCustom({
      sessionId: "background-session",
      update: {
        sessionUpdate: "status_message",
        status: { type: "notice", message: "Background working" },
      },
    });
    expect(store.getState().notice).toBeNull();
    expect(store.getState().oauth).toBeNull();

    await store.getState().openSession("background-session");
    expect(store.getState().currentId).toBe("background-session");
    expect(store.getState().notice).toBe("Background working");

    alpha.emitCustom({
      sessionId: "background-session",
      update: {
        sessionUpdate: "status_message",
        status: {
          type: "notice",
          message:
            "[OAuth: github] authorize at https://github.com/login/oauth/authorize?client_id=fg",
        },
      },
    });
    expect(store.getState().oauth).toEqual({
      url: "https://github.com/login/oauth/authorize?client_id=fg",
    });
  });

  it("uses the owning backend label for inactive completion attention items", async () => {
    const alpha = new PoolConnection("alpha", "shared-session");
    const beta = new PoolConnection("beta", "shared-session");
    const store = createAppStore(
      async () => (activeId === "alpha" ? alpha : beta),
      async () => bootFor(activeId),
    );
    await store.getState().init();
    store.setState({
      currentId: "shared-session",
      currentThreadId: "source-thread",
      sessions: [
        {
          sessionId: "shared-session",
          cwd: "C:\\work",
          title: "Source thread",
        } as never,
      ],
      items: [{ kind: "user", id: "u1", text: "hello" }],
    });
    store.getState().openHandoffPreview({
      backendId: "beta",
      backendName: "Beta",
    });
    await store.getState().confirmHandoff();
    expect(activeId).toBe("beta");
    store.setState({
      sessions: [
        {
          sessionId: "shared-session",
          cwd: "C:\\work",
          title: "Beta main",
        } as never,
      ],
    });
    store.getState().setDelegatedSessions({
      "alpha:shared-session": "Alpha worker",
    });

    alpha.emitRun("shared-session", "run-alpha");
    alpha.emitRun("shared-session", null);

    const item = store
      .getState()
      .attention.find(
        (entry) => entry.backendId === "alpha" && entry.kind === "done",
      );
    expect(item?.summary).toBe("Alpha worker");
  });

  it("labels bubbled delegated approvals from the owning backend when session ids collide", async () => {
    const alpha = new PoolConnection("alpha", "shared-session");
    const beta = new PoolConnection("beta", "shared-session");
    const store = createAppStore(
      async () => (activeId === "alpha" ? alpha : beta),
      async () => bootFor(activeId),
    );
    await store.getState().init();
    store.setState({
      currentId: "shared-session",
      currentThreadId: "source-thread",
      sessions: [
        {
          sessionId: "shared-session",
          cwd: "C:\\work",
          title: "Source thread",
        } as never,
      ],
      items: [{ kind: "user", id: "u1", text: "hello" }],
    });
    store.getState().openHandoffPreview({
      backendId: "beta",
      backendName: "Beta",
    });
    await store.getState().confirmHandoff();
    expect(activeId).toBe("beta");
    store.setState({
      currentId: "parent-session",
      currentThreadId: "parent-thread",
    });
    store.getState().setDelegatedSessions({
      "alpha:shared-session": "Alpha worker",
      "beta:shared-session": "Beta worker",
    });

    const alphaPending = alpha.requestPermission("shared-session");
    expect(store.getState().permission).toMatchObject({
      backendId: "alpha",
      sessionId: "shared-session",
      childThreadName: "Alpha worker",
    });
    store.getState().answerPermission("allow");
    await expect(alphaPending).resolves.toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });

    const betaPending = beta.requestPermission("shared-session");
    expect(store.getState().permission).toMatchObject({
      backendId: "beta",
      sessionId: "shared-session",
      childThreadName: "Beta worker",
    });
    store.getState().answerPermission("allow");
    await expect(betaPending).resolves.toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
  });

  it("does not hide another backend's session that reuses a side-chat id", async () => {
    const alpha = new PoolConnection("alpha", "shared-session");
    const beta = new PoolConnection("beta", "shared-session");
    beta.sessionList = [
      {
        sessionId: "shared-session",
        cwd: "C:\\work",
        title: "Beta main session",
      },
    ];
    const store = createAppStore(
      async () => (activeId === "alpha" ? alpha : beta),
      async () => bootFor(activeId),
    );
    await store.getState().init();
    store.setState({
      currentId: "shared-session",
      currentThreadId: "alpha-thread",
      workspace: "C:\\work",
      workspaceScope: "local",
      status: "ready",
    });
    await store.getState().openSideChat();
    expect(store.getState().sideChat?.sessionId).toBe("shared-session");

    await store.getState().newSession(undefined, undefined, "beta");

    expect(activeId).toBe("beta");
    expect(store.getState().sideChat).toBeNull();
    expect(
      store.getState().sessions.some((session) => session.sessionId === "shared-session"),
    ).toBe(true);
  });

  it("routes colliding approvals and elicitations by owning backend", async () => {
    const alpha = new PoolConnection("alpha", "shared-session");
    const beta = new PoolConnection("beta", "shared-session");
    const store = createAppStore(
      async () => (activeId === "alpha" ? alpha : beta),
      async () => bootFor(activeId),
    );
    await store.getState().init();
    store.setState({
      currentId: "shared-session",
      currentThreadId: "source-thread",
      sessions: [
        {
          sessionId: "shared-session",
          cwd: "C:\\work",
          title: "Source thread",
        } as never,
      ],
      items: [{ kind: "user", id: "u1", text: "carry this over" }],
    });
    store.getState().openHandoffPreview({
      backendId: "beta",
      backendName: "Beta",
    });
    await store.getState().confirmHandoff();
    expect(activeId).toBe("beta");
    expect(store.getState().currentId).toBe("shared-session");

    const alphaPermission = alpha.requestPermission("shared-session");
    expect(store.getState().permission).toBeNull();
    const betaPermission = beta.requestPermission("shared-session");
    expect(store.getState().permission?.backendId).toBe("beta");
    expect(store.getState().permission?.sessionId).toBe("shared-session");

    store.getState().answerPermission("allow");
    await expect(betaPermission).resolves.toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    let alphaPermissionResolved = false;
    void alphaPermission?.then(() => {
      alphaPermissionResolved = true;
    });
    await Promise.resolve();
    expect(alphaPermissionResolved).toBe(false);
    expect(
      store.getState().answerPermissionForSession(
        "shared-session",
        "allow",
        "alpha",
      ),
    ).toBe(true);
    await expect(alphaPermission).resolves.toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });

    const alphaElicitation = alpha.requestElicitation("shared-session");
    expect(store.getState().elicitation).toBeNull();
    const betaElicitation = beta.requestElicitation("shared-session");
    expect(store.getState().elicitation?.backendId).toBe("beta");
    expect(store.getState().elicitation?.sessionId).toBe("shared-session");
    await store.getState().answerElicitation({ name: "ok" });
    await expect(betaElicitation).resolves.toEqual({
      action: "accept",
      content: { name: "ok" },
    });
    alpha.disconnect();
    await expect(alphaElicitation).resolves.toEqual({ action: "cancel" });
  });
});
