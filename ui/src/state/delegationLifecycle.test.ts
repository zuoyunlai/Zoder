import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PromptResponse, SessionNotification } from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";

const invokeMock = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
);

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: invokeMock,
}));

import { createAppStore } from "./store";

class WakeConnection implements AcpConnection {
  prompts: Array<{ sessionId: string; text: string }> = [];
  cancelled: string[] = [];
  holdPrompt = false;
  newSessionId = "s1";
  failNewSession = false;
  private release: (() => void) | null = null;
  private updateHandler = (_notification: SessionNotification) => {};

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return {
      sessions: [{ sessionId: "s1", cwd: "C:\\work", title: "Parent" }],
    } as never;
  }
  async loadSession() {
    return {} as never;
  }
  async newSession() {
    if (this.failNewSession) throw new Error("new session failed");
    return { sessionId: this.newSessionId } as never;
  }
  async prompt(sessionId: string, content: unknown): Promise<PromptResponse> {
    const text = Array.isArray(content)
      ? (content as Array<{ text?: string }>)
          .map((block) => block.text ?? "")
          .join("")
      : String(content);
    this.prompts.push({ sessionId, text });
    if (this.holdPrompt) {
      await new Promise<void>((resolve) => {
        this.release = resolve;
      });
    }
    return { stopReason: "end_turn" } as PromptResponse;
  }
  releasePrompt() {
    this.release?.();
    this.release = null;
  }
  async cancel(sessionId?: string) {
    if (sessionId) this.cancelled.push(sessionId);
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
  emitTurnEnd(sessionId: string, activeRunId: string | null) {
    this.updateHandler({
      sessionId,
      update: {
        sessionUpdate: "session_info_update",
        _meta: { goose: { activeRunId } },
      },
    } as SessionNotification);
  }
  onPermissionRequest() {}
  onClosed() {}
  close() {}
}

const parentThread = {
  threadId: "p1",
  backendId: "bundled",
  acpSessionId: "s1",
  title: "Parent",
};

async function readyStore(connection: WakeConnection) {
  const store = createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\work",
    backendId: "bundled",
    backendKind: "bundled",
  });
  await store.getState().init();
  store.setState({
    currentId: "s1",
    currentThreadId: "p1",
    workspace: "C:\\work",
    workspaceScope: "local",
    status: "ready",
  });
  return store;
}

function commands(name: string): unknown[][] {
  return invokeMock.mock.calls.filter(([command]) => command === name);
}

describe("delegation lifecycle store wiring", () => {
  beforeEach(() => {
    window.localStorage.clear();
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (...callArgs: unknown[]) => {
      const command = String(callArgs[0]);
      const args = callArgs[1];
      if (command === "thread_list") {
        return { version: 1, threads: [parentThread] };
      }
      if (command === "orchestration_claim_wake") {
        const input = args as { messageId: string; mode: string };
        return {
          messageId: input.messageId,
          parentThreadId: "p1",
          body: "委派任务回报（来源：子线程 child，任务 t1，结果 succeeded）\n> child done",
          deliveryState: `claimed:${input.mode}`,
        };
      }
      if (command === "orchestration_ack_wake") {
        return { messageId: "w1", deliveryState: "delivered" };
      }
      return undefined;
    });
  });

  it("delivers a persisted idle-parent wake as a synthetic session/prompt once", async () => {
    const connection = new WakeConnection();
    const store = await readyStore(connection);
    await store.getState().deliverDelegationWakes(
      [
        {
          messageId: "w1",
          parentThreadId: "p1",
          body: "委派任务回报（来源：子线程 child，任务 t1，结果 succeeded）\n> child done",
          deliveryState: "pending",
        },
      ],
      [parentThread],
    );

    expect(connection.prompts).toEqual([
      { sessionId: "s1", text: "委派任务回报（来源：子线程 child，任务 t1，结果 succeeded）\n> child done" },
    ]);
    expect(commands("orchestration_claim_wake")[0]).toEqual([
      "orchestration_claim_wake",
      { messageId: "w1", mode: "prompt" },
    ]);
    expect(commands("orchestration_ack_wake")[0]).toEqual([
      "orchestration_ack_wake",
      { messageId: "w1", state: "delivered" },
    ]);
    expect(commands("orchestration_settle_turn")).toContainEqual([
      "orchestration_settle_turn",
      { threadId: "p1", reason: "completed" },
    ]);
  });

  it("queues a wake while the parent is busy and sends it after the turn ends", async () => {
    const connection = new WakeConnection();
    connection.holdPrompt = true;
    const store = await readyStore(connection);
    const running = store.getState().send("work on parent", []);
    await vi.waitFor(() => expect(connection.prompts).toHaveLength(1));

    await store.getState().deliverDelegationWakes(
      [
        {
          messageId: "w1",
          parentThreadId: "p1",
          body: "委派任务回报（来源：子线程 child，任务 t1，结果 succeeded）\n> child done",
          deliveryState: "pending",
        },
      ],
      [parentThread],
    );
    expect(commands("orchestration_claim_wake")[0]).toEqual([
      "orchestration_claim_wake",
      { messageId: "w1", mode: "queued" },
    ]);
    expect(commands("orchestration_ack_wake")[0]).toEqual([
      "orchestration_ack_wake",
      { messageId: "w1", state: "queued" },
    ]);
    expect(store.getState().queued).toBe(1);

    connection.holdPrompt = false;
    connection.releasePrompt();
    await running;
    await vi.waitFor(() =>
      expect(connection.prompts.some((entry) => entry.text.includes("委派任务回报（来源：子线程 child，任务 t1，结果 succeeded）\n> child done"))).toBe(true),
    );
    expect(store.getState().queued).toBe(0);
  });

  it("delivers thread_send prompts and thread_interrupt cancels to target threads", async () => {
    const connection = new WakeConnection();
    const store = await readyStore(connection);
    await store.getState().deliverDelegationWakes(
      [
        {
          messageId: "msg-1",
          parentThreadId: "p1",
          kind: "thread_send",
          body: "[Zoder MCP thread message from p1]\nhello",
          deliveryState: "pending",
        },
        {
          messageId: "int-1",
          parentThreadId: "p1",
          kind: "thread_interrupt",
          body: "interrupt requested by p1",
          deliveryState: "pending",
        },
      ],
      [parentThread],
    );

    expect(connection.prompts).toEqual([
      {
        sessionId: "s1",
        text: "[Zoder MCP thread message from p1]\nhello",
      },
    ]);
    expect(connection.cancelled).toEqual(["s1"]);
    expect(commands("orchestration_claim_wake")).toEqual([
      ["orchestration_claim_wake", { messageId: "msg-1", mode: "prompt" }],
      ["orchestration_claim_wake", { messageId: "int-1", mode: "prompt" }],
    ]);
    expect(commands("orchestration_ack_wake")).toEqual([
      ["orchestration_ack_wake", { messageId: "msg-1", state: "delivered" }],
      ["orchestration_ack_wake", { messageId: "int-1", state: "delivered" }],
    ]);
  });

  it("settles the delegated dispatch when a turn ends without worker_done", async () => {
    const connection = new WakeConnection();
    const store = await readyStore(connection);
    expect(store.getState().currentId).toBe("s1");
    connection.emitTurnEnd("s1", "run-1");
    connection.emitTurnEnd("s1", null);
    await vi.waitFor(() =>
      expect(commands("orchestration_settle_turn")).toContainEqual([
        "orchestration_settle_turn",
        { threadId: "p1", reason: "completed" },
      ]),
    );
  });

  it("creates a child session, binds its thread and sends the delegated task spec", async () => {
    const childThread = {
      threadId: "c1",
      backendId: "bundled",
      workspace: "C:\\work",
      workspaceScope: "local" as const,
      hostId: "local",
      title: "Fix the bug",
      relation: "delegated" as const,
      parentThreadId: "p1",
      permissionMode: "workspace_write",
      isolation: { kind: "shared" as const },
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    invokeMock.mockImplementation(async (...callArgs: unknown[]) => {
      const command = String(callArgs[0]);
      if (command === "orchestration_claim_dispatch") {
        return {
          dispatchId: "d1",
          taskId: "t1",
          backendId: "bundled",
          threadId: "c1",
          attempt: 1,
          deliveryState: "claimed",
          deliveryAttempts: 1,
        };
      }
      if (command === "thread_list" || command === "thread_upsert") {
        return { version: 1, threads: [parentThread, childThread] };
      }
      return undefined;
    });
    const connection = new WakeConnection();
    connection.newSessionId = "child-session";
    const store = await readyStore(connection);

    await store.getState().deliverDelegationDispatches(
      [
        {
          taskId: "t1",
          status: "dispatched",
          spec: "Fix the bug",
          currentDispatchId: "d1",
        },
      ],
      [
        {
          dispatchId: "d1",
          taskId: "t1",
          backendId: "bundled",
          threadId: "c1",
          attempt: 1,
          deliveryState: "pending",
        },
      ],
      [childThread],
    );

    expect(connection.prompts).toEqual([
      {
        sessionId: "child-session",
        text: "[Zoder delegation task t1, dispatch d1; call worker_done with these IDs when done]\nFix the bug",
      },
    ]);
    expect(commands("orchestration_claim_dispatch")).toEqual([
      ["orchestration_claim_dispatch", { dispatchId: "d1" }],
    ]);
    expect(commands("thread_upsert")[0]?.[1]).toMatchObject({
      thread: { threadId: "c1", acpSessionId: "child-session" },
    });
    expect(commands("orchestration_ack_dispatch")).toContainEqual([
      "orchestration_ack_dispatch",
      { dispatchId: "d1", state: "delivered" },
    ]);
    expect(commands("orchestration_settle_turn")).toContainEqual([
      "orchestration_settle_turn",
      { threadId: "c1", reason: "completed" },
    ]);
  });

  it("releases a claimed dispatch for retry when child session creation fails", async () => {
    const childThread = {
      threadId: "c1",
      backendId: "bundled",
      acpSessionId: undefined,
      workspace: "C:\\work",
      workspaceScope: "local" as const,
      hostId: "local",
      title: "Fix the bug",
      relation: "delegated" as const,
      parentThreadId: "p1",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    invokeMock.mockImplementation(async (...callArgs: unknown[]) => {
      const command = String(callArgs[0]);
      if (command === "orchestration_claim_dispatch") {
        return { dispatchId: "d1", deliveryState: "claimed", deliveryAttempts: 1 };
      }
      return undefined;
    });
    const connection = new WakeConnection();
    connection.failNewSession = true;
    const store = await readyStore(connection);

    await store.getState().deliverDelegationDispatches(
      [{ taskId: "t1", status: "dispatched", spec: "Fix", currentDispatchId: "d1" }],
      [
        {
          dispatchId: "d1",
          taskId: "t1",
          backendId: "bundled",
          threadId: "c1",
          attempt: 1,
          deliveryState: "pending",
        },
      ],
      [childThread],
    );

    expect(connection.prompts).toEqual([]);
    expect(commands("thread_upsert")).toEqual([]);
    expect(commands("orchestration_ack_dispatch")).toEqual([
      ["orchestration_ack_dispatch", { dispatchId: "d1", state: "pending" }],
    ]);
  });

  it("skips a dispatch whose atomic claim was denied or already delivered", async () => {
    const childThread = {
      threadId: "c1",
      backendId: "bundled",
      workspace: "C:\\work",
      workspaceScope: "local" as const,
      hostId: "local",
      title: "Fix",
      relation: "delegated" as const,
      parentThreadId: "p1",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    invokeMock.mockImplementation(async (...callArgs: unknown[]) => {
      if (String(callArgs[0]) === "orchestration_claim_dispatch") return null;
      return undefined;
    });
    const connection = new WakeConnection();
    connection.newSessionId = "child-session";
    const store = await readyStore(connection);

    await store.getState().deliverDelegationDispatches(
      [{ taskId: "t1", status: "dispatched", spec: "Fix", currentDispatchId: "d1" }],
      [
        {
          dispatchId: "d1",
          taskId: "t1",
          backendId: "bundled",
          threadId: "c1",
          attempt: 1,
          deliveryState: "pending",
        },
        {
          dispatchId: "d0",
          taskId: "t0",
          backendId: "bundled",
          threadId: "c1",
          attempt: 1,
          deliveryState: "delivered",
        },
      ],
      [childThread],
    );
    await store.getState().deliverDelegationDispatches(
      [{ taskId: "t0", status: "dispatched", spec: "Old", currentDispatchId: "d0" }],
      [
        {
          dispatchId: "d0",
          taskId: "t0",
          backendId: "bundled",
          threadId: "c1",
          attempt: 1,
          deliveryState: "delivered",
        },
      ],
      [childThread],
    );

    expect(commands("orchestration_claim_dispatch")).toHaveLength(1);
    expect(connection.prompts).toEqual([]);
    expect(commands("thread_upsert")).toEqual([]);
  });

  it("persists ask and gate answers through the orchestration commands", async () => {
    invokeMock.mockImplementation(async (...callArgs: unknown[]) => {
      const command = String(callArgs[0]);
      if (command === "orchestration_answer_gate") {
        return {
          gateId: "g1",
          taskId: "t1",
          question: "Deploy?",
          options: ["yes", "no"],
          resolution: "yes",
          answeredBy: "user",
        };
      }
      if (command === "orchestration_answer_ask") {
        return {
          messageId: "m1",
          kind: "ask",
          body: "Which branch?",
          answer: "main",
          answeredBy: "user",
        };
      }
      return undefined;
    });
    const connection = new WakeConnection();
    const store = await readyStore(connection);
    store.getState().setDelegationState(
      [{ messageId: "m1", threadId: "c1", body: "Which branch?" }],
      [{ gateId: "g1", taskId: "t1", question: "Deploy?", options: ["yes", "no"] }],
    );

    expect(await store.getState().answerDelegationGate("g1", "yes")).toBe("ok");
    expect(store.getState().delegationGates[0].resolution).toBe("yes");
    expect(await store.getState().answerDelegationAsk("m1", "main")).toBe("ok");
    expect(store.getState().delegationAsks[0].answer).toBe("main");
    expect(await store.getState().answerDelegationAsk("m1", "other")).toBe(
      "answer_conflict",
    );
  });
});
