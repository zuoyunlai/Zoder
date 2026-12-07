import { beforeEach, describe, expect, it } from "vitest";
import type {
  SessionNotification,
  SessionUpdate,
} from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import { createAppStore } from "./store";

class SubagentConnection implements AcpConnection {
  private handler: ((notification: SessionNotification) => void) | null = null;

  emit(sessionId: string, update: SessionUpdate) {
    this.handler?.({
      sessionId,
      update,
    } as SessionNotification);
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
  onSessionUpdate(handler: (notification: SessionNotification) => void) {
    this.handler = handler;
  }
  onPermissionRequest() {}
  onClosed() {}
  close() {}
}

function completion(
  subtype: "tasks_update" | "tasks_complete",
  stats: Record<string, number>,
  extra: Record<string, unknown> = {},
) {
  return {
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    _meta: {
      toolNotification: {
        type: "message",
        params: {
          data: {
            type: "task_execution",
            subtype,
            stats,
            ...extra,
          },
        },
      },
    },
  } as unknown as SessionUpdate;
}

async function readyStore() {
  const connection = new SubagentConnection();
  const store = createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\",
  });
  await store.getState().init();
  await store.getState().newSession();
  return { store, connection };
}

describe("subagent attention", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("adds an error item when a background subagent finishes with failures", async () => {
    const { store, connection } = await readyStore();

    connection.emit(
      "s2",
      completion(
        "tasks_complete",
        { total: 2, completed: 1, failed: 1, success_rate: 50 },
        { failed_tasks: [{ id: "b", name: "write", error: "boom" }] },
      ),
    );

    expect(store.getState().attention).toEqual([
      expect.objectContaining({
        sessionId: "s2",
        kind: "error",
        title: expect.stringContaining("1"),
      }),
    ]);
  });

  it("adds a done item for a successful background subagent", async () => {
    const { store, connection } = await readyStore();

    connection.emit(
      "s2",
      completion("tasks_complete", {
        total: 2,
        completed: 2,
        failed: 0,
        success_rate: 100,
      }),
    );

    expect(store.getState().attention).toEqual([
      expect.objectContaining({ sessionId: "s2", kind: "done" }),
    ]);
  });

  it("ignores running progress", async () => {
    const { store, connection } = await readyStore();

    connection.emit(
      "s2",
      completion("tasks_update", {
        total: 2,
        pending: 0,
        running: 1,
        completed: 1,
        failed: 0,
      }),
    );

    expect(store.getState().attention).toEqual([]);
  });
});
