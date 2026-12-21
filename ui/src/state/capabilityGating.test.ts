import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentCapabilities,
  InitializeResponse,
} from "@agentclientprotocol/sdk";
import type { AcpConnection, ToolListItem } from "../acp/connection";
import {
  effectiveAvailability,
  resetCapabilityProbes,
} from "../backendCapabilities";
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
  newSessionResult: unknown = { sessionId: "s1" };
  renameSucceeds = false;

  async initialize() {
    return { protocolVersion: 1 } as InitializeResponse;
  }
  async listSessions() {
    return { sessions: [] } as never;
  }
  async newSession() {
    return this.newSessionResult as never;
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
    if (this.renameSucceeds) return {};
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

  it("probes goose families on another agent once, then remembers unsupported", async () => {
    const { connection, store } = makeHarness();
    store.setState({ backendInfo: CLAUDE_INFO });

    // No _meta.goose marker: unknown still attempts so a backend that merely
    // omits the marker can prove support by actually serving the method.
    await expect(store.getState().listTools("s1")).resolves.toEqual([]);
    expect(connection.listToolsCalls).toBe(1);
    await expect(store.getState().listTools("s1")).resolves.toEqual([]);
    expect(connection.listToolsCalls).toBe(1);

    await expect(
      store.getState().exportSession("s1", "markdown"),
    ).rejects.toThrow("当前后端不支持导出会话");
    expect(connection.exportCalls).toBe(1);
  });

  it("enables a goose family on a non-goose backend when the method succeeds", async () => {
    const { connection, store } = makeHarness();
    store.setState({ backendInfo: CLAUDE_INFO });
    const tools: ToolListItem[] = [
      { name: "shell", description: "run", parameters: [], inputSchema: {} },
    ];
    connection.listToolsResult = tools;

    await expect(store.getState().listTools("s1")).resolves.toEqual(tools);
    await expect(store.getState().listTools("s1")).resolves.toEqual(tools);
    expect(connection.listToolsCalls).toBe(2);
  });

  it("ignores a stale probe that settles after the generation changes", async () => {
    const { connection, store } = makeHarness();
    store.setState({
      backendInfo: CLAUDE_INFO,
      backendStatus: {
        generation: 1,
        incarnation: 1,
        activeId: "claude",
        kind: "stdio",
        state: "ready",
      },
    });
    useAppStore.setState({
      backendStatus: {
        generation: 1,
        incarnation: 1,
        activeId: "claude",
        kind: "stdio",
        state: "ready",
      },
    });
    let release!: () => void;
    connection.listTools = async () => {
      connection.listToolsCalls += 1;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      throw methodNotFound();
    };
    const pending = store.getState().listTools("s1");
    await vi.waitFor(() => expect(release).toBeDefined());
    // Runtime was replaced while the request was in flight.
    useAppStore.setState({
      backendStatus: {
        generation: 2,
        incarnation: 2,
        activeId: "claude",
        kind: "stdio",
        state: "ready",
      },
    });
    release();
    await expect(pending).resolves.toEqual([]);
    // The new generation must not inherit the old -32601 verdict: the call is
    // still allowed to probe once.
    connection.listTools = async () => {
      connection.listToolsCalls += 1;
      return [];
    };
    await store.getState().listTools("s1");
    expect(connection.listToolsCalls).toBe(2);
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
  it("probes skills once on a backend without the marker then skips the compare", async () => {
    const { connection, store } = makeHarness();
    serveSkillsLock();
    connection.listSkillsError = methodNotFound();
    store.setState({
      backendInfo: CLAUDE_INFO,
      workspace: "C:\\ws",
      notice: null,
    });

    await expect(store.getState().checkSkillsLock()).resolves.toEqual([]);
    expect(store.getState().notice).toBeNull();
    expect(connection.listSkillsCalls).toBe(1);
    // The recorded -32601 verdict gates the next check without another call.
    await expect(store.getState().checkSkillsLock()).resolves.toEqual([]);
    expect(connection.listSkillsCalls).toBe(1);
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

  it("records session-advertised modes and configOptions as capability probes", async () => {
    const { connection, store } = makeHarness();
    store.setState({ backendInfo: CLAUDE_INFO });
    connection.newSessionResult = {
      sessionId: "s1",
      modes: { currentModeId: "auto", availableModes: [{ id: "auto", name: "auto" }] },
      configOptions: [{ id: "model", currentValue: "a", options: [] }],
    };
    await store.getState().newSession();
    expect(
      effectiveAvailability(
        "modes",
        CLAUDE_INFO.agentInfo ?? null,
        CLAUDE_INFO.agentCapabilities ?? null,
      ),
    ).toBe("on");
    expect(
      effectiveAvailability(
        "configOptions",
        CLAUDE_INFO.agentInfo ?? null,
        CLAUDE_INFO.agentCapabilities ?? null,
      ),
    ).toBe("on");
  });

  it("records a successful goose action on a non-goose backend as supported", async () => {
    const { connection, store } = makeHarness();
    store.setState({ backendInfo: CLAUDE_INFO });
    connection.renameSucceeds = true;
    await expect(
      store.getState().renameSession("s1", "新标题"),
    ).resolves.toBeUndefined();
    expect(connection.renameCalls).toBe(1);
    expect(
      effectiveAvailability(
        "sessionOps",
        CLAUDE_INFO.agentInfo ?? null,
        CLAUDE_INFO.agentCapabilities ?? null,
      ),
    ).toBe("on");
  });
});
