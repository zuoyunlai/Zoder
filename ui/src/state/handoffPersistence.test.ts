import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PromptResponse, SessionNotification } from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import type { Bootstrap } from "../bootstrap";

const invokeMock = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
);

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: invokeMock,
}));

import { createAppStore } from "./store";

class HandoffConnection implements AcpConnection {
  prompts: Array<{ sessionId: string; text: string }> = [];
  private updateHandler = (_notification: SessionNotification) => {};
  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return { sessions: [] } as never;
  }
  async newSession() {
    return { sessionId: "handoff-session" } as never;
  }
  async loadSession() {
    return {} as never;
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
  onPermissionRequest() {}
  onClosed(_handler: () => void) {}
  close() {}
  emit(sessionId: string, text: string) {
    this.updateHandler({
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      },
    });
  }
}

const BOOT: Bootstrap = {
  acpUrl: "ws://127.0.0.1:1/acp",
  token: "token",
  cwd: "C:\\work",
  backendId: "bundled",
  backendKind: "bundled",
  workspaceScope: "local",
  generation: 1,
  incarnation: 1,
  liveness: "live",
};

describe("handoff thread provenance", () => {
  let threads: Array<Record<string, unknown>>;

  beforeEach(() => {
    window.localStorage.clear();
    threads = [];
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (...callArgs: unknown[]) => {
      const command = String(callArgs[0]);
      const args = callArgs[1] as Record<string, unknown> | undefined;
      switch (command) {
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

  it("labels the new thread title and metadata as lossy with its source thread", async () => {
    const connection = new HandoffConnection();
    const store = createAppStore(async () => connection, BOOT);
    await store.getState().init();
    store.setState({
      currentId: "source-session",
      currentThreadId: "source-thread",
      sessions: [
        {
          sessionId: "source-session",
          cwd: "C:\\work",
          title: "Source thread",
        } as never,
      ],
      items: [
        { kind: "user", id: "u1", text: "carry this over" },
        { kind: "assistant", id: "a1", text: "done" },
      ],
    });

    store.getState().openHandoffPreview({
      backendId: "bundled",
      backendName: "内置 goose",
    });
    expect(store.getState().handoff?.sourceTitle).toBe("Source thread");
    await store.getState().confirmHandoff();

    expect(store.getState().handoff).toBeNull();
    expect(connection.prompts).toHaveLength(1);
    expect(store.getState().notice).toContain("源线程已保留");
    const upserts = invokeMock.mock.calls.filter(([command]) => command === "thread_upsert");
    expect(upserts).toHaveLength(1);
    const thread = (upserts[0][1] as { thread: Record<string, unknown> }).thread;
    expect(thread.acpSessionId).toBe("handoff-session");
    expect(thread.handoff).toEqual({
      lossy: true,
      sourceThreadId: "source-thread",
      sourceTitle: "Source thread",
    });
    expect(String(thread.title)).toContain("有损接力");
    expect(String(thread.title)).toContain("Source thread");
    expect(invokeMock.mock.calls.some(([command]) => command === "thread_delete")).toBe(false);
  });
});
