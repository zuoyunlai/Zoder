import { describe, expect, it, vi } from "vitest";
import type {
  AcpConnection,
} from "./acp/connection";
import type { SessionNotification, SessionUpdate } from "@agentclientprotocol/sdk";
import {
  applyProbeUpdate,
  runSkillProbe,
  type ProbeProgress,
} from "./skillProbe";

function toolCall(
  name: string,
  input: Record<string, unknown> = {},
  kind = "other",
): SessionUpdate {
  return {
    sessionUpdate: "tool_call",
    toolCallId: Math.random().toString(36),
    title: name,
    kind,
    status: "completed",
    rawInput: input,
    _meta: {
      goose: { toolCall: { toolName: name, extensionName: "developer" } },
    },
  } as unknown as SessionUpdate;
}

function stubConnection(
  updates: SessionUpdate[],
  promptResult: () => Promise<unknown> = async () => ({ stopReason: "end_turn" }),
): AcpConnection {
  let handler = (_notification: SessionNotification) => {};
  return {
    initialize: vi.fn(async () => ({ protocolVersion: 1 })),
    onSessionUpdate: (next: (notification: SessionNotification) => void) => {
      handler = next;
    },
    onPermissionRequest: vi.fn(),
    onClosed: vi.fn(),
    close: vi.fn(),
    newSession: vi.fn(async () => ({ sessionId: "s1" })),
    prompt: vi.fn(async () => {
      for (const update of updates) {
        handler({ sessionId: "s1", update } as SessionNotification);
      }
      return promptResult();
    }),
  } as unknown as AcpConnection;
}

describe("applyProbeUpdate", () => {
  it("marks a skill loaded before code", () => {
    let progress: ProbeProgress = { loaded: false, firstCode: false };
    progress = applyProbeUpdate(progress, toolCall("load_skill", { name: "x" }), "x");

    expect(progress.loaded).toBe(true);
    expect(progress.firstCode).toBe(false);
  });

  it("marks code before the skill", () => {
    let progress: ProbeProgress = { loaded: false, firstCode: false };
    progress = applyProbeUpdate(
      progress,
      toolCall("developer__text_editor", { command: "create", path: "a.ts" }),
      "x",
    );
    progress = applyProbeUpdate(progress, toolCall("load_skill", { name: "x" }), "x");

    expect(progress).toEqual({ loaded: true, firstCode: true });
  });

  it("ignores a different skill and read-only tools", () => {
    let progress: ProbeProgress = { loaded: false, firstCode: false };
    progress = applyProbeUpdate(progress, toolCall("load_skill", { name: "y" }), "x");
    progress = applyProbeUpdate(progress, toolCall("read", { path: "a.ts" }, "read"), "x");

    expect(progress).toEqual({ loaded: false, firstCode: false });
  });
});

describe("runSkillProbe", () => {
  const base = {
    acpUrl: "ws://127.0.0.1:1/acp#ticket-auth",
    ticket: "t",
    cwd: "G:\\probe",
    prompt: "do the task",
    skillName: "x",
    timeoutMs: 1000,
  };

  it("returns before-code", async () => {
    const connection = stubConnection([
      toolCall("load_skill", { name: "x" }),
      toolCall("developer__text_editor", { command: "create", path: "a.ts" }),
    ]);
    const result = await runSkillProbe({
      ...base,
      connect: async () => connection,
    });

    expect(result.verdict).toBe("before-code");
    expect(result.loadedSkills).toEqual(["x"]);
    expect(connection.close).toHaveBeenCalled();
  });

  it("returns after-code", async () => {
    const connection = stubConnection([
      toolCall("developer__text_editor", { command: "create", path: "a.ts" }),
      toolCall("load_skill", { name: "x" }),
    ]);
    const result = await runSkillProbe({
      ...base,
      connect: async () => connection,
    });

    expect(result.verdict).toBe("after-code");
  });

  it("returns missed when nothing loads", async () => {
    const connection = stubConnection([toolCall("read", {}, "read")]);
    const result = await runSkillProbe({
      ...base,
      connect: async () => connection,
    });

    expect(result.verdict).toBe("missed");
    expect(result.loadedSkills).toEqual([]);
  });

  it("returns timeout when the turn never finishes", async () => {
    const connection = stubConnection([], () => new Promise(() => {}));
    const result = await runSkillProbe({
      ...base,
      prompt: "slow",
      timeoutMs: 10,
      connect: async () => connection,
    });

    expect(result.verdict).toBe("timeout");
    expect(connection.close).toHaveBeenCalled();
  });
});
