import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentCapabilities,
  InitializeResponse,
} from "@agentclientprotocol/sdk";
import type { AcpConnection, ToolListItem } from "../acp/connection";
import { resetCapabilityProbes } from "../backendCapabilities";
import type { SkillEntry } from "../skills";
import { createAppStore, useAppStore } from "./store";

/** Workspace fixture: a lock that would report drift against an empty list. */
const SKILLS_LOCK_JSON = JSON.stringify({
  version: 1,
  skills: { review: { hash: "stale" } },
});

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
}));

/** `read_workspace_file` serves the lock above; everything else is absent. */
vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: () => false,
}));

function serveSkillsLock(): void {
  invokeMock.mockImplementation(async (command: unknown) =>
    command === "read_workspace_file" ? SKILLS_LOCK_JSON : undefined,
  );
}

function methodNotFound(): Error {
  return Object.assign(new Error("Method not found"), { code: -32601 });
}

/**
 * Goose extensions exist as methods but the upstream answers `-32601`, which is
 * exactly the shape a non-goose backend produces through the bridge.
 */
class GatedConnection implements AcpConnection {
  renameCalls = 0;
  exportCalls = 0;
  listToolsCalls = 0;
  listSkillsCalls = 0;
  renameError: unknown = null;
  listToolsError: unknown = null;
  listToolsResult: ToolListItem[] | null = null;
  listSkillsError: unknown = null;

  async initialize() {
    return { protocolVersion: 1 } as InitializeResponse;
  }
  async listSessions() {
    return { sessions: [] } as never;
  }
  async newSession() {
    return { sessionId: "s1" } as never;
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
    return { configOptions: [] } as never;
  }
  onSessionUpdate() {}
  onPermissionRequest() {}
  onClosed() {}
  close() {}

  async renameSession() {
    this.renameCalls += 1;
    throw this.renameError ?? methodNotFound();
  }
  async exportSession(): Promise<string> {
    this.exportCalls += 1;
    throw methodNotFound();
  }
  async listTools() {
    this.listToolsCalls += 1;
    if (this.listToolsError) throw this.listToolsError;
    if (this.listToolsResult) return this.listToolsResult;
    throw methodNotFound();
  }
  async listSkills(): Promise<SkillEntry[]> {
    this.listSkillsCalls += 1;
    if (this.listSkillsError) throw this.listSkillsError;
    return [];
  }
}

const GOOSE_INFO: InitializeResponse = {
  protocolVersion: 1,
  agentInfo: { name: "goose", version: "1.62.0" },
  agentCapabilities: { _meta: { goose: {} } } as AgentCapabilities,
};

const CLAUDE_INFO: InitializeResponse = {
  protocolVersion: 1,
  agentInfo: { name: "claude", version: "1.0.0" },
  agentCapabilities: {},
};

function makeHarness() {
  const connection = new GatedConnection();
  const store = createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\",
  });
  return { connection, store };
}

afterEach(() => {
  resetCapabilityProbes();
  invokeMock.mockReset();
  useAppStore.setState({ backendInfo: null, backendStatus: null });
});

describe("goose call gating", () => {
  it("fails a user action on method-not-found and remembers the family is off", async () => {
    const { connection, store } = makeHarness();
    // Unknown (no handshake yet) still attempts: unknown is not off.
    await expect(
      store.getState().renameSession("s1", "标题"),
    ).rejects.toThrow("当前后端不支持重命名会话");
    expect(connection.renameCalls).toBe(1);

    // The failed probe now answers off, so the second call never reaches the
    // backend.
    await expect(
      store.getState().renameSession("s1", "标题"),
    ).rejects.toThrow("当前后端不支持重命名会话");
    expect(connection.renameCalls).toBe(1);
  });

  it("falls back silently for a passive fetch and stops retrying it", async () => {
    const { connection, store } = makeHarness();
    await expect(store.getState().listTools("s1")).resolves.toEqual([]);
    expect(connection.listToolsCalls).toBe(1);

    await expect(store.getState().listTools("s1")).resolves.toEqual([]);
    expect(connection.listToolsCalls).toBe(1);
  });

  it("refuses goose families outright on another agent", async () => {
    const { connection, store } = makeHarness();
    store.setState({ backendInfo: CLAUDE_INFO });

    await expect(store.getState().listTools("s1")).resolves.toEqual([]);
    expect(connection.listToolsCalls).toBe(0);

    await expect(
      store.getState().exportSession("s1", "markdown"),
    ).rejects.toThrow("当前后端不支持导出会话");
    expect(connection.exportCalls).toBe(0);
  });

  it("keeps the payload a goose backend serves", async () => {
    const { connection, store } = makeHarness();
    store.setState({ backendInfo: GOOSE_INFO });
    const tools: ToolListItem[] = [
      { name: "shell", description: "run", parameters: [], inputSchema: {} },
    ];
    connection.listToolsResult = tools;

    await expect(store.getState().listTools("s1")).resolves.toEqual(tools);
    expect(connection.listToolsCalls).toBe(1);
  });

  it("propagates errors that are not method-not-found", async () => {
    const { connection, store } = makeHarness();
    const boom = Object.assign(new Error("backend exploded"), { code: -32000 });
    connection.renameError = boom;

    await expect(store.getState().renameSession("s1", "标题")).rejects.toBe(boom);

    // The tool list keeps its existing catch-and-empty behavior.
    connection.listToolsError = boom;
    await expect(store.getState().listTools("s1")).resolves.toEqual([]);
    expect(store.getState().error).toBe("backend exploded");
  });
});

describe("skills lock gating", () => {
  it("skips the lock compare on a backend without skills", async () => {
    const { connection, store } = makeHarness();
    serveSkillsLock();
    store.setState({
      backendInfo: CLAUDE_INFO,
      workspace: "C:\\ws",
      notice: null,
    });

    // A `[]` fallback would compare the lock against nothing, mark `review`
    // missing and surface 技能锁有 N 处变更 on every connect.
    await expect(store.getState().checkSkillsLock()).resolves.toEqual([]);
    expect(store.getState().notice).toBeNull();
    expect(connection.listSkillsCalls).toBe(0);
  });

  it("keeps the lock compare silent when the backend answers method-not-found", async () => {
    const { connection, store } = makeHarness();
    serveSkillsLock();
    connection.listSkillsError = methodNotFound();
    store.setState({ workspace: "C:\\ws", notice: null });

    await expect(store.getState().checkSkillsLock()).resolves.toEqual([]);
    expect(store.getState().notice).toBeNull();
    expect(connection.listSkillsCalls).toBe(1);
  });
});
