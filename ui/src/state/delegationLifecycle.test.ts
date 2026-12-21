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
    return { sessionId: "s1" } as never;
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
          body: "[system] child done",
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
          body: "[system] child done",
          deliveryState: "pending",
        },
      ],
      [parentThread],
    );

    expect(connection.prompts).toEqual([
      { sessionId: "s1", text: "[system] child done" },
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
          body: "[system] child done",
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
      expect(connection.prompts.some((entry) => entry.text.includes("[system] child done"))).toBe(true),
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
