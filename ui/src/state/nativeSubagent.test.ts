import { beforeEach, describe, expect, it } from "vitest";
import type { SessionNotification } from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import { createAppStore } from "./store";
import { threadIdForSession } from "../threadBinding";

class NativeConnection implements AcpConnection {
  private customHandler: ((params: unknown) => void) | null = null;

  emitCustom(params: unknown) {
    this.customHandler?.(params);
  }

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return {
      sessions: [{ sessionId: "s1", cwd: "C:\\", title: "One" }],
    } as never;
  }
  async newSession() {
    return { sessionId: "s1", modes: {}, configOptions: [] } as never;
  }
  async loadSession() {
    return {} as never;
  }
  async prompt() {
    return { stopReason: "end_turn" } as never;
  }
  async cancel() {}
  async setMode() {
    return {};
  }
  async setConfigOption() {
    return { configOptions: [] };
  }
  onSessionUpdate(_handler: (notification: SessionNotification) => void) {}
  onCustomNotification(handler: (params: unknown) => void) {
    this.customHandler = handler;
  }
  onPermissionRequest() {}
  onClosed() {}
  close() {}
}

function taskUpdate(subtype: string, extra: Record<string, unknown> = {}) {
  return {
    type: "task_execution",
    subtype,
    ...extra,
  };
}

async function readyStore() {
  const connection = new NativeConnection();
  const store = createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\",
  });
  await store.getState().init();
  await store.getState().newSession();
  return { store, connection };
}

describe("native subagent events", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("applies native task events to the current session", async () => {
    const { store, connection } = await readyStore();

    connection.emitCustom({
      sessionId: "s1",
      update: {
        sessionUpdate: "subagent_task",
        parentToolCallId: "t1",
        event: taskUpdate("tasks_update", {
          stats: { total: 1, pending: 0, running: 1, completed: 0, failed: 0 },
          tasks: [{ id: "a", status: "Running", task_name: "scan" }],
        }),
      },
    });

    expect(store.getState().items).toEqual([
      expect.objectContaining({
        kind: "tool",
        toolCallId: "t1",
        subagent: expect.objectContaining({ total: 1 }),
      }),
    ]);

    connection.emitCustom({
      sessionId: "s1",
      update: {
        sessionUpdate: "subagent_task",
        parentToolCallId: "t1",
        event: taskUpdate("line_output", { task_id: "a", output: "first line" }),
      },
    });

    const tool = store.getState().items[0];
    expect(tool.kind).toBe("tool");
    if (tool.kind === "tool") {
      expect(tool.subagent?.tasks[0]).toMatchObject({
        id: "a",
        output: "first line",
      });
    }
  });

  it("applies the same subagent flow on an external backend (P1 T015)", async () => {
    // Symmetric rights: an external backend goes through the same shared path
    // as bundled — no name check, no special-case rejection — and attribution
    // carries the external backend's id and derived thread id.
    const connection = new NativeConnection();
    const store = createAppStore(async () => connection, {
      acpUrl: "ws://127.0.0.1:1/acp",
      token: "token",
      cwd: "C:\\",
      backendId: "claude-code",
      backendKind: "stdio",
    });
    await store.getState().init();
    await store.getState().newSession();
    expect(store.getState().currentThreadId).toBe(
      threadIdForSession("claude-code", "s1"),
    );

    connection.emitCustom({
      sessionId: "s2",
      update: {
        sessionUpdate: "subagent_task",
        parentToolCallId: "t2",
        event: taskUpdate("tasks_complete", {
          stats: { total: 1, completed: 0, failed: 1, success_rate: 0 },
          failed_tasks: [{ id: "a", name: "scan", error: "boom" }],
        }),
      },
    });

    expect(store.getState().attention).toEqual([
      expect.objectContaining({
        sessionId: "s2",
        kind: "error",
        backendId: "claude-code",
        threadId: threadIdForSession("claude-code", "s2"),
      }),
    ]);
  });

  it("adds attention for a background session's native completion", async () => {
    const { store, connection } = await readyStore();

    connection.emitCustom({
      sessionId: "s2",
      update: {
        sessionUpdate: "subagent_task",
        parentToolCallId: "t2",
        event: taskUpdate("tasks_complete", {
          stats: { total: 1, completed: 0, failed: 1, success_rate: 0 },
          failed_tasks: [{ id: "a", name: "scan", error: "boom" }],
        }),
      },
    });

    expect(store.getState().attention).toEqual([
      expect.objectContaining({ sessionId: "s2", kind: "error" }),
    ]);
  });
});
