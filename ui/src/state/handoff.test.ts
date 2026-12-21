import { beforeEach, describe, expect, it } from "vitest";
import type { PromptResponse, SessionNotification } from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import { createAppStore } from "./store";

class HandoffConnection implements AcpConnection {
  prompts: Array<{ sessionId: string; text: string }> = [];
  private updateHandler = (_notification: SessionNotification) => {};
  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return { sessions: [{ sessionId: "s1", cwd: "C:\\work", title: "Source thread" }] } as never;
  }
  async newSession() {
    return { sessionId: "s1" } as never;
  }
  async loadSession() {
    return {} as never;
  }
  async prompt(sessionId: string, content: unknown): Promise<PromptResponse> {
    const text = Array.isArray(content)
      ? (content as Array<{ text?: string }>).map((block) => block.text ?? "").join("")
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

function makeStore(connection: HandoffConnection) {
  return createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\work",
  });
}

describe("handoff store flow (P3 T044)", () => {
  beforeEach(() => window.localStorage.clear());

  it("builds a preview only on explicit user action and cancels it", async () => {
    const connection = new HandoffConnection();
    const store = await makeStore(connection);
    await store.getState().init();
    await store.getState().newSession();
    store.setState({
      items: [
        { kind: "user", id: "u1", text: "first question" },
        { kind: "thought", id: "t1", text: "hidden reasoning" },
        { kind: "assistant", id: "a1", text: "answer" },
      ],
    });
    // Error / quota / disconnect states do not open a handoff preview.
    store.setState({ error: "quota exhausted", status: "error" });
    expect(store.getState().handoff).toBeNull();

    store.getState().openHandoffPreview({ backendId: "codex", backendName: "Codex" });
    const preview = store.getState().handoff;
    expect(preview).not.toBeNull();
    expect(preview?.sourceTitle).toBe("Source thread");
    expect(preview?.targetBackendName).toBe("Codex");
    expect(preview?.seed.text).toContain("first question");
    expect(preview?.seed.text).not.toContain("hidden reasoning");
    expect(preview?.seed.lossy).toBe(true);

    store.getState().cancelHandoff();
    expect(store.getState().handoff).toBeNull();
  });

  it("confirms by creating a new session and seeding it, keeping the source thread", async () => {
    const connection = new HandoffConnection();
    const store = await makeStore(connection);
    await store.getState().init();
    await store.getState().newSession();
    const sourceThreadId = store.getState().currentThreadId;
    store.setState({
      items: [
        { kind: "user", id: "u1", text: "carry this over" },
        { kind: "assistant", id: "a1", text: "done" },
      ],
    });
    store.getState().openHandoffPreview({ backendId: "bundled", backendName: "goose" });
    await store.getState().confirmHandoff();
    expect(store.getState().handoff).toBeNull();
    expect(connection.prompts).toHaveLength(1);
    expect(connection.prompts[0].text).toContain("[有损接力种子]");
    expect(connection.prompts[0].text).toContain("carry this over");
    expect(store.getState().notice).toContain("源线程已保留");
    // Source thread identity still exists (a new thread may be bound, but nothing deleted).
    expect(sourceThreadId).toBeTruthy();
  });

  it("prefers a non-source target, switches explicitly, and refuses a missing target", async () => {
    const connection = new HandoffConnection();
    const store = await makeStore(connection);
    await store.getState().init();
    await store.getState().newSession();
    store.setState({
      items: [
        { kind: "user", id: "u1", text: "carry this over" },
        { kind: "assistant", id: "a1", text: "done" },
      ],
    });
    store.getState().openHandoffPreview({
      backendId: "bundled",
      backendName: "goose",
      targets: [
        { backendId: "claude", backendName: "Claude" },
        { backendId: "codex", backendName: "Codex" },
      ],
    });
    const opened = store.getState().handoff!;
    expect(opened.targetBackendId).toBe("claude");
    expect(opened.targetBackendName).toBe("Claude");
    expect(opened.targetOptions).toHaveLength(2);
    expect(opened.sourceBackendId).toBeTruthy();

    store.getState().setHandoffTarget("codex", "wrong");
    expect(store.getState().handoff?.targetBackendId).toBe("codex");
    expect(store.getState().handoff?.targetBackendName).toBe("Codex");
    store.getState().setHandoffTarget("missing", "Missing");
    expect(store.getState().handoff?.targetBackendId).toBe("codex");

    store.setState({
      handoff: { ...store.getState().handoff!, targetBackendId: "" },
    });
    await store.getState().confirmHandoff();
    expect(store.getState().error).toContain("请选择接力目标后端");
    expect(store.getState().handoff).not.toBeNull();
    expect(connection.prompts).toHaveLength(0);
  });

  it("tracks fan-out selections and shared-workspace choice in the store", async () => {
    const connection = new HandoffConnection();
    const store = await makeStore(connection);
    await store.getState().init();
    store.getState().setFanoutBackends(["claude", "codex", "claude"]);
    expect(store.getState().fanoutBackends).toEqual(["claude", "codex"]);
    expect(store.getState().fanoutSharedWorkspace).toBe(false);
    store.getState().setFanoutSharedWorkspace(true);
    expect(store.getState().fanoutSharedWorkspace).toBe(true);
  });
});

describe("delegation store slice (P3 T043)", () => {
  it("mirrors asks/gates and enforces first-answer-wins on gates", async () => {
    const connection = new HandoffConnection();
    const store = await makeStore(connection);
    await store.getState().init();
    store.getState().setDelegationState(
      [{ messageId: "m1", threadId: "c1", body: "Which branch?" }],
      [
        {
          gateId: "g1",
          taskId: "t1",
          question: "Deploy?",
          options: ["yes", "no"],
        },
      ],
    );
    expect(store.getState().delegationAsks).toHaveLength(1);
    expect(await store.getState().answerDelegationGate("g1", "maybe")).toBe(
      "invalid_option",
    );
    expect(await store.getState().answerDelegationGate("g1", "yes")).toBe("ok");
    expect(store.getState().delegationGates[0].resolution).toBe("yes");
    expect(await store.getState().answerDelegationGate("g1", "yes")).toBe("ok");
    expect(await store.getState().answerDelegationGate("g1", "no")).toBe(
      "answer_conflict",
    );
    expect(store.getState().error).toContain("answer_conflict");
    expect(store.getState().delegationGates[0].resolution).toBe("yes");
  });
});

describe("fanout store execution (P3 T045)", () => {
  it("creates one thread per backend with independent worktree paths by default", async () => {
    const connection = new HandoffConnection();
    const store = await makeStore(connection);
    await store.getState().init();
    store.setState({ workspace: "C:\\work", fanoutSharedWorkspace: false });
    const lanes = await store.getState().submitFanout(
      [
        { backendId: "claude", name: "Claude" },
        { backendId: "codex", name: "Codex" },
      ],
      "Fix the tests",
    );
    expect(lanes).toHaveLength(2);
    expect(lanes[0].workspace).not.toBe(lanes[1].workspace);
    expect(lanes.every((lane) => lane.isolation.kind === "worktree")).toBe(true);
    expect(store.getState().notice).toContain("独立 worktree");

    store.getState().setFanoutSharedWorkspace(true);
    const shared = await store.getState().submitFanout(
      [{ backendId: "claude", name: "Claude" }],
      "Fix the tests",
    );
    expect(shared[0].isolation.kind).toBe("shared");
    expect(store.getState().notice).toContain("并发修改风险");
  });
});

describe("continuation store flow (T054)", () => {
  it("previews a lossy chat continuation and seeds a new session, keeping source", async () => {
    const connection = new HandoffConnection();
    const store = await makeStore(connection);
    await store.getState().init();
    await store.getState().newSession();
    store.getState().openContinuationPreview({
      sourceKind: "chat",
      sourceId: "s1",
      sourceLabel: "Source chat",
      chatItems: [
        { kind: "user", id: "u1", text: "keep this" },
        { kind: "thought", id: "t1", text: "hidden reasoning" },
        { kind: "assistant", id: "a1", text: "answer" },
      ],
      target: {
        backendId: "bundled",
        name: "goose",
        kind: "chat",
        nativeResume: false,
        importable: true,
      },
    });
    const preview = store.getState().continuation;
    expect(preview?.seed.text).toContain("[有损续接种子]");
    expect(preview?.seed.text).toContain("keep this");
    expect(preview?.seed.text).not.toContain("hidden reasoning");
    await store.getState().confirmContinuation();
    expect(store.getState().continuation).toBeNull();
    expect(connection.prompts.at(-1)?.text).toContain("[有损续接种子]");
    expect(store.getState().notice).toContain("原会话已保留");
  });

  it("refuses unsupported targets with a visible reason", async () => {
    const connection = new HandoffConnection();
    const store = await makeStore(connection);
    await store.getState().init();
    store.getState().openContinuationPreview({
      sourceKind: "terminal",
      sourceId: "t1",
      terminalRaw: "hello",
      target: {
        backendId: "x",
        name: "X",
        kind: "terminal",
        nativeResume: false,
        importable: false,
      },
    });
    expect(store.getState().continuation?.unsupportedReason).toContain(
      "不支持原生续接或导入",
    );
    const before = connection.prompts.length;
    await store.getState().confirmContinuation();
    expect(connection.prompts.length).toBe(before);
  });

  it("switches continuation targets and recomputes support", async () => {
    const connection = new HandoffConnection();
    const store = await makeStore(connection);
    await store.getState().init();
    const unsupported = {
      backendId: "x",
      name: "X",
      kind: "terminal" as const,
      nativeResume: false,
      importable: false,
    };
    const supported = {
      backendId: "bundled",
      name: "goose",
      kind: "chat" as const,
      nativeResume: false,
      importable: true,
    };
    store.getState().openContinuationPreview({
      sourceKind: "terminal",
      sourceId: "t1",
      terminalRaw: "hello",
      target: unsupported,
      targets: [unsupported, supported],
    });
    expect(store.getState().continuation?.targetOptions).toHaveLength(2);
    expect(store.getState().continuation?.unsupportedReason).toContain(
      "不支持原生续接或导入",
    );
    store.getState().setContinuationTarget(supported);
    expect(store.getState().continuation?.target.backendId).toBe("bundled");
    expect(store.getState().continuation?.unsupportedReason).toBeUndefined();
    store.getState().setContinuationTarget({
      ...supported,
      backendId: "not-listed",
    });
    expect(store.getState().continuation?.target.backendId).toBe("bundled");

    store.setState({
      continuation: {
        ...store.getState().continuation!,
        target: { ...supported, backendId: "" },
      },
    });
    const before = connection.prompts.length;
    await store.getState().confirmContinuation();
    expect(store.getState().error).toContain("请选择续接目标后端");
    expect(connection.prompts.length).toBe(before);
  });
});
