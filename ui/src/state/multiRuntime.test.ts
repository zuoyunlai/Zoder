import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PromptResponse, SessionNotification } from "@agentclientprotocol/sdk";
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
  cancelled: string[] = [];
  newSessionCalls = 0;
  closed = false;
  private updateHandler = (_notification: SessionNotification) => {};
  private closeHandlers: Array<() => void> = [];

  constructor(readonly backendId: string) {}

  emitRun(sessionId: string, runId: string | null) {
    this.updateHandler({
      sessionId,
      update: {
        sessionUpdate: "session_info_update",
        _meta: { goose: { activeRunId: runId } },
      },
    } as SessionNotification);
  }

  disconnect() {
    this.closed = true;
    for (const handler of [...this.closeHandlers]) handler();
  }

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return { sessions: [] } as never;
  }
  async loadSession() {
    return {} as never;
  }
  async newSession() {
    this.newSessionCalls += 1;
    return { sessionId: `${this.backendId}-s${this.newSessionCalls}` } as never;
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
  async cancel(sessionId: string) {
    this.cancelled.push(sessionId);
  }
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
    this.closeHandlers.push(handler);
  }
  close() {
    this.disconnect();
  }
}

const ACTIVE_BOOT: Bootstrap = {
  acpUrl: "ws://alpha/acp",
  token: "alpha-token",
  cwd: "C:\\alpha",
  backendId: "alpha",
  backendKind: "stdio",
  workspaceScope: "local",
  generation: 1,
  incarnation: 1,
  liveness: "live",
};

function betaBoot(profileId: string): Bootstrap {
  return {
    acpUrl: `ws://${profileId}/acp`,
    token: `${profileId}-token`,
    cwd: `C:\\${profileId}`,
    backendId: profileId,
    backendKind: "stdio",
    workspaceScope: "local",
    generation: 1,
    incarnation: 1,
    liveness: "live",
  };
}

function harness() {
  const connections: PoolConnection[] = [];
  const store = createAppStore(
    async (boot?: Bootstrap) => {
      const id = boot?.backendId ?? "alpha";
      const connection = new PoolConnection(id);
      connections.push(connection);
      return connection;
    },
    async () => ({ ...ACTIVE_BOOT }),
  );
  return {
    store,
    connections,
    forBackend(id: string) {
      return connections.find((connection) => connection.backendId === id);
    },
  };
}

function commands(name: string): unknown[][] {
  return invokeMock.mock.calls.filter(([command]) => command === name);
}

describe("multi-runtime connection pool", () => {
  let threads: Array<Record<string, unknown>>;

  afterEach(() => {
    setFeatureEnabled("MultiBackend", false);
  });

  beforeEach(() => {
    window.localStorage.clear();
    setFeatureEnabled("MultiBackend", true);
    threads = [];
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (...callArgs: unknown[]) => {
      const command = String(callArgs[0]);
      const args = callArgs[1] as Record<string, unknown> | undefined;
      switch (command) {
        case "backend_runtime_ensure": {
          const id = String(args?.profileId ?? "");
          if (!id || id === "alpha") {
            throw new Error(`unexpected runtime ensure for ${id}`);
          }
          return betaBoot(id);
        }
        case "thread_list":
          return { version: 1, threads };
        case "thread_upsert": {
          const thread = args?.thread as Record<string, unknown>;
          threads = threads.filter((item) => item.threadId !== thread.threadId);
          threads.push(thread);
          return { version: 1, threads };
        }
        case "workspace_git_worktree_create":
          return `${String(args?.workspace)}\\.worktrees\\${String(args?.name)}`;
        case "mcp_registry_list":
          return { version: 1, entries: [] };
        case "mcp_grants_list":
          return { version: 1, grants: [] };
        case "orchestration_claim_wake": {
          const input = args as { messageId: string; mode: string };
          return {
            messageId: input.messageId,
            parentThreadId: "p-beta",
            body: "委派任务回报（来源：子线程 child，任务 t1，结果 succeeded）\n> child done",
            deliveryState: `claimed:${input.mode}`,
          };
        }
        case "orchestration_ack_wake":
          return { messageId: args?.messageId, deliveryState: args?.state };
        case "backend_runtime_stop":
          return null;
        default:
          return undefined;
      }
    });
  });

  it("delivers a wake to a parent thread on a non-active pooled backend", async () => {
    const { store, forBackend } = harness();
    await store.getState().init();
    await store.getState().deliverDelegationWakes(
      [
        {
          messageId: "w1",
          parentThreadId: "p-beta",
          body: "委派任务回报（来源：子线程 child，任务 t1，结果 succeeded）\n> child done",
          deliveryState: "pending",
        },
      ],
      [
        {
          threadId: "p-beta",
          backendId: "beta",
          acpSessionId: "beta-session",
          title: "Beta parent",
        },
      ],
    );

    expect(commands("backend_runtime_ensure")).toContainEqual([
      "backend_runtime_ensure",
      { profileId: "beta" },
    ]);
    const beta = forBackend("beta");
    const alpha = forBackend("alpha");
    expect(beta?.prompts).toEqual([
      { sessionId: "beta-session", text: "委派任务回报（来源：子线程 child，任务 t1，结果 succeeded）\n> child done" },
    ]);
    expect(alpha?.prompts).toEqual([]);
    expect(commands("orchestration_ack_wake")).toContainEqual([
      "orchestration_ack_wake",
      { messageId: "w1", state: "delivered" },
    ]);
  });

  it("fans out sessions and prompts over distinct backend connections without switching", async () => {
    const { store, forBackend } = harness();
    await store.getState().init();
    store.setState({ workspace: "C:\\work", workspaceScope: "local" });
    const lanes = await store.getState().submitFanout(
      [
        { backendId: "alpha", name: "Alpha" },
        { backendId: "beta", name: "Beta" },
      ],
      "Fix the tests",
    );
    expect(lanes).toHaveLength(2);
    expect(commands("backend_select")).toHaveLength(0);
    expect(commands("backend_runtime_ensure")).toContainEqual([
      "backend_runtime_ensure",
      { profileId: "beta" },
    ]);
    const alpha = forBackend("alpha");
    const beta = forBackend("beta");
    expect(alpha?.newSessionCalls).toBe(1);
    expect(beta?.newSessionCalls).toBe(1);
    await vi.waitFor(() => {
      expect(alpha?.prompts.some((entry) => entry.text.includes("Fix the tests"))).toBe(true);
      expect(beta?.prompts.some((entry) => entry.text.includes("Fix the tests"))).toBe(true);
    });
    expect(threads.map((thread) => thread.backendId).sort()).toEqual(["alpha", "beta"]);
    expect(threads.every((thread) => Boolean(thread.acpSessionId))).toBe(true);
    expect(commands("workspace_git_worktree_create")).toHaveLength(2);
  });

  it("stops one pooled runtime without closing or disturbing the active backend", async () => {
    const { store, forBackend } = harness();
    await store.getState().init();
    await store.getState().deliverDelegationWakes(
      [
        {
          messageId: "w1",
          parentThreadId: "p-beta",
          body: "委派任务回报（来源：子线程 child，任务 t1，结果 succeeded）\n> child done",
          deliveryState: "pending",
        },
      ],
      [
        {
          threadId: "p-beta",
          backendId: "beta",
          acpSessionId: "beta-session",
          title: "Beta parent",
        },
      ],
    );
    const alpha = forBackend("alpha");
    const beta = forBackend("beta");
    expect(beta).toBeTruthy();
    await store.getState().stopBackendRuntime("beta");
    expect(beta?.closed).toBe(true);
    expect(alpha?.closed).toBe(false);
    expect(commands("backend_runtime_stop")).toContainEqual([
      "backend_runtime_stop",
      { profileId: "beta" },
    ]);
  });

  it("routes cascade cancel to the pooled connection that owns the session", async () => {
    const { store, forBackend } = harness();
    threads = [
      {
        threadId: "p-alpha",
        backendId: "alpha",
        acpSessionId: "alpha-session",
        workspace: "C:\\work",
        workspaceScope: "local",
        hostId: "local",
        title: "Parent",
        relation: "main",
        createdAt: "1",
        updatedAt: "1",
      },
      {
        threadId: "c-beta",
        backendId: "beta",
        acpSessionId: "beta-session",
        workspace: "C:\\work",
        workspaceScope: "local",
        hostId: "local",
        title: "Child",
        relation: "delegated",
        parentThreadId: "p-alpha",
        createdAt: "1",
        updatedAt: "1",
      },
    ];
    await store.getState().init();
    await store.getState().cancelThreadSessions([
      { sessionId: "beta-session", backendId: "beta" },
    ]);

    const beta = forBackend("beta");
    const alpha = forBackend("alpha");
    expect(beta?.cancelled).toContain("beta-session");
    expect(alpha?.cancelled).not.toContain("beta-session");
    expect(commands("orchestration_settle_turn")).toContainEqual([
      "orchestration_settle_turn",
      { threadId: "c-beta", reason: "cancelled" },
    ]);
  });

  it("keeps cascade cancel on the requested backend when child session ids collide", async () => {
    const { store, forBackend } = harness();
    threads = [
      {
        threadId: "c-beta",
        backendId: "beta",
        acpSessionId: "shared-session",
        workspace: "C:\\work",
        workspaceScope: "local",
        hostId: "local",
        title: "Beta child",
        relation: "delegated",
        parentThreadId: "p-alpha",
        createdAt: "1",
        updatedAt: "1",
      },
      {
        threadId: "c-alpha",
        backendId: "alpha",
        acpSessionId: "shared-session",
        workspace: "C:\\work",
        workspaceScope: "local",
        hostId: "local",
        title: "Alpha child",
        relation: "delegated",
        parentThreadId: "p-alpha",
        createdAt: "1",
        updatedAt: "1",
      },
    ];
    await store.getState().init();
    await store.getState().cancelThreadSessions([
      { sessionId: "shared-session", backendId: "beta" },
    ]);

    const beta = forBackend("beta");
    const alpha = forBackend("alpha");
    expect(beta?.cancelled).toContain("shared-session");
    expect(alpha?.cancelled).not.toContain("shared-session");
    expect(commands("orchestration_settle_turn")).toContainEqual([
      "orchestration_settle_turn",
      { threadId: "c-beta", reason: "cancelled" },
    ]);
    expect(commands("orchestration_settle_turn")).not.toContainEqual([
      "orchestration_settle_turn",
      { threadId: "c-alpha", reason: "cancelled" },
    ]);
  });

  it("clears and settles background running sessions when a pooled backend disconnects", async () => {
    const { store, forBackend } = harness();
    threads = [
      {
        threadId: "p-beta",
        backendId: "beta",
        acpSessionId: "beta-session",
        workspace: "C:\\work",
        workspaceScope: "local",
        hostId: "local",
        title: "Beta parent",
        relation: "main",
        createdAt: "1",
        updatedAt: "1",
      },
    ];
    await store.getState().init();
    await store.getState().deliverDelegationWakes(
      [
        {
          messageId: "w1",
          parentThreadId: "p-beta",
          kind: "wake",
          body: "child done",
          deliveryState: "pending",
        },
      ],
      [
        {
          threadId: "p-beta",
          backendId: "beta",
          acpSessionId: "beta-session",
          title: "Beta parent",
        },
      ],
    );
    const beta = forBackend("beta");
    expect(beta?.prompts).toEqual([
      { sessionId: "beta-session", text: "child done" },
    ]);
    beta?.emitRun("beta-session", "run-beta");
    beta?.disconnect();

    await vi.waitFor(() =>
      expect(commands("orchestration_settle_turn")).toContainEqual([
        "orchestration_settle_turn",
        { threadId: "p-beta", reason: "disconnected" },
      ]),
    );
  });
});
