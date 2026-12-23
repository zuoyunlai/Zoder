import { beforeEach, describe, expect, it } from "vitest";
import type { AcpConnection } from "../acp/connection";
import type { SessionNotification } from "@agentclientprotocol/sdk";
import type { Bootstrap } from "../bootstrap";
import { saveLastSession, saveWorkspace } from "../workspace";
import { setDefaultMode } from "../preferences";
import { createAppStore } from "./store";

class SwitchConnection implements AcpConnection {
  lastMode = "";
  lastModel = "";

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return { sessions: [] } as never;
  }
  async newSession() {
    return {
      sessionId: "s1",
      modes: {
        currentModeId: "auto",
        availableModes: [
          { id: "auto", name: "auto" },
          { id: "approve", name: "approve" },
        ],
      },
      configOptions: [
        {
          id: "model",
          type: "select",
          currentValue: "a",
          options: [{ value: "a" }, { value: "b" }],
        },
      ],
    } as never;
  }
  async loadSession() {
    return {} as never;
  }
  async prompt() {
    return { stopReason: "end_turn" } as never;
  }
  async cancel() {}
  async setMode(_sessionId: string, modeId: string) {
    this.lastMode = modeId;
    return {};
  }
  async setConfigOption(
    _sessionId: string,
    configId: string,
    value: string,
  ) {
    if (configId === "model") this.lastModel = value;
    return {
      configOptions: [
        {
          id: "model",
          type: "select",
          currentValue: value,
          options: [{ value }],
        },
      ],
    } as never;
  }
  onSessionUpdate() {}
  onPermissionRequest() {}
  onClosed() {}
  close() {}
}

describe("mode and model switching", () => {
  it("updates local state after a successful switch", async () => {
    const connection = new SwitchConnection();
    const store = createAppStore(async () => connection, {
      acpUrl: "ws://127.0.0.1:1/acp",
      token: "token",
      cwd: "C:\\",
    });

    await store.getState().init();
    await store.getState().newSession();

    await store.getState().setMode("approve");
    expect(connection.lastMode).toBe("approve");
    expect(
      (store.getState().modes as { currentModeId?: string }).currentModeId,
    ).toBe("approve");

    await store.getState().setModel("b");
    expect(connection.lastModel).toBe("b");
    const model = (
      store.getState().configOptions as Array<{
        id: string;
        currentValue?: string;
      }>
    ).find((option) => option.id === "model");
    expect(model?.currentValue).toBe("b");
  });

  it("only applies Zoder's default mode to the built-in goose backend", async () => {
    setDefaultMode("approve");
    try {
      const builtinConnection = new SwitchConnection();
      const builtinStore = createAppStore(async () => builtinConnection, {
        acpUrl: "ws://127.0.0.1:1/acp",
        token: "token",
        cwd: "C:\\",
      });
      await builtinStore.getState().init();
      await builtinStore.getState().newSession();
      expect(builtinConnection.lastMode).toBe("approve");

      const externalConnection = new SwitchConnection();
      const externalStore = createAppStore(async () => externalConnection, {
        acpUrl: "ws://127.0.0.1:1/acp",
        token: "token",
        cwd: "C:\\",
        backendId: "claude",
        backendKind: "stdio",
      });
      await externalStore.getState().init();
      await externalStore.getState().newSession();
      expect(externalConnection.lastMode).toBe("");
      expect(
        (externalStore.getState().modes as { currentModeId?: string })
          .currentModeId,
      ).toBe("auto");
    } finally {
      setDefaultMode("smart_approve");
    }
  });
});

class BackendConnection implements AcpConnection {
  closed = false;
  newSessionCalls = 0;
  cancelled: string[] = [];
  deleted: string[] = [];
  moved: Array<{ sessionId: string; workingDir: string }> = [];
  moveGate: Promise<void> | null = null;
  onMoveStarted: (() => void) | null = null;
  private updateHandler = (_notification: SessionNotification) => {};
  newSessionGate: Promise<void> | null = null;
  onNewSessionStarted: (() => void) | null = null;
  newSessionError: Error | null = null;
  private closedHandler: (() => void) | null = null;

  constructor(
    readonly backendId: string,
    private sessionList: Array<Record<string, unknown>>,
  ) {}

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return { sessions: this.sessionList } as never;
  }
  async loadSession() {
    return {} as never;
  }
  async newSession() {
    this.newSessionCalls += 1;
    this.onNewSessionStarted?.();
    if (this.newSessionGate) await this.newSessionGate;
    if (this.newSessionError) throw this.newSessionError;
    return { sessionId: `${this.backendId}-new` } as never;
  }
  async forkSession(sessionId: string) {
    return { sessionId: `${sessionId}-fork` } as never;
  }
  async prompt() {
    return { stopReason: "end_turn" } as never;
  }
  async cancel(sessionId: string) {
    this.cancelled.push(sessionId);
  }
  async deleteSession(sessionId: string) {
    this.deleted.push(sessionId);
    return {};
  }
  async updateSessionWorkingDir(sessionId: string, workingDir: string) {
    this.moved.push({ sessionId, workingDir });
    this.onMoveStarted?.();
    if (this.moveGate) await this.moveGate;
    return {};
  }
  async setMode() {
    return {};
  }
  async setConfigOption() {
    return { configOptions: [] };
  }
  emitUpdate(sessionId: string, text: string) {
    this.updateHandler({
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      },
    } as SessionNotification);
  }
  onSessionUpdate(handler: (notification: SessionNotification) => void) {
    this.updateHandler = handler;
  }
  onPermissionRequest() {}
  onClosed(handler: () => void) {
    this.closedHandler = handler;
  }
  close() {
    this.closed = true;
  }
  drop() {
    this.closedHandler?.();
  }
}

const SESSIONS: Record<string, Array<Record<string, unknown>>> = {
  alpha: [
    { sessionId: "a1", cwd: "C:\\alpha", title: "Alpha one" },
    { sessionId: "a2", cwd: "C:\\alpha", title: "Alpha two" },
  ],
  beta: [{ sessionId: "b1", cwd: "C:\\beta", title: "Beta one" }],
};

const BOOTSTRAPS: Record<string, Bootstrap> = {
  alpha: {
    acpUrl: "ws://alpha/acp",
    token: "alpha-token",
    cwd: "C:\\alpha",
    backendId: "alpha",
  },
  beta: {
    acpUrl: "ws://beta/acp",
    token: "beta-token",
    cwd: "C:\\beta",
    backendId: "beta",
  },
};

function switchHarness() {
  let current = "alpha";
  let holdBackend: string | null = null;
  let heldResolve: (() => void) | null = null;
  let releaseResolve: (() => void) | null = null;
  const created: BackendConnection[] = [];

  const store = createAppStore(
    async () => {
      const backendId = current;
      if (holdBackend === backendId) {
        holdBackend = null;
        heldResolve?.();
        await new Promise<void>((resolve) => {
          releaseResolve = resolve;
        });
      }
      const connection = new BackendConnection(backendId, SESSIONS[backendId]);
      created.push(connection);
      return connection;
    },
    async () => BOOTSTRAPS[current],
  );

  return {
    store,
    useBackend(id: string) {
      current = id;
    },
    holdNextConnection(id: string) {
      holdBackend = id;
      return new Promise<void>((resolve) => {
        heldResolve = resolve;
      });
    },
    releaseHeldConnection() {
      releaseResolve?.();
      releaseResolve = null;
    },
    createdFor(id: string) {
      return created.filter((connection) => connection.backendId === id);
    },
  };
}

const ids = (store: ReturnType<typeof switchHarness>["store"]) =>
  store.getState().sessions.map((session) => session.sessionId);

describe("backend switch namespaces", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps sessions, workspace and last session apart per backend", async () => {
    saveWorkspace("D:\\alpha-proj", "alpha");
    saveLastSession("D:\\alpha-proj", "a2", "alpha");
    saveWorkspace("D:\\beta-proj", "beta");

    const harness = switchHarness();
    await harness.store.getState().init();

    expect(harness.store.getState().workspace).toBe("D:\\alpha-proj");
    expect(ids(harness.store)).toEqual(["a1", "a2"]);
    expect(harness.store.getState().currentId).toBe("a2");
    const alphaConnection = harness.createdFor("alpha")[0];

    harness.useBackend("beta");
    await harness.store.getState().resetBackend();

    expect(alphaConnection.closed).toBe(true);
    expect(ids(harness.store)).toEqual(["b1"]);
    expect(harness.store.getState().workspace).toBe("D:\\beta-proj");
    expect(harness.store.getState().currentId).toBeNull();
    expect(harness.store.getState().items).toHaveLength(0);
    expect(harness.store.getState().status).toBe("ready");

    harness.useBackend("alpha");
    await harness.store.getState().resetBackend();

    expect(ids(harness.store)).toEqual(["a1", "a2"]);
    expect(harness.store.getState().workspace).toBe("D:\\alpha-proj");
    expect(harness.store.getState().currentId).toBe("a2");
  });

  it("discards a connection that resolves after a reset", async () => {
    const harness = switchHarness();
    const held = harness.holdNextConnection("alpha");
    const staleInit = harness.store.getState().init();
    await held;

    harness.useBackend("beta");
    await harness.store.getState().resetBackend();

    harness.releaseHeldConnection();
    await staleInit;

    const staleConnection = harness.createdFor("alpha")[0];
    expect(staleConnection.closed).toBe(true);
    expect(ids(harness.store)).toEqual(["b1"]);
    expect(harness.store.getState().status).toBe("ready");
    expect(harness.store.getState().currentId).toBeNull();

    await harness.store.getState().newSession();
    expect(harness.createdFor("beta")[0].newSessionCalls).toBe(1);
    expect(staleConnection.newSessionCalls).toBe(0);
  });

  it("keeps a late session list from overwriting the new backend", async () => {
    const harness = switchHarness();
    await harness.store.getState().init();
    const alpha = harness.createdFor("alpha")[0];
    expect(alpha).toBeDefined();

    let releaseMove!: () => void;
    let markMoveStarted!: () => void;
    alpha.moveGate = new Promise<void>((resolve) => {
      releaseMove = resolve;
    });
    const moveStarted = new Promise<void>((resolve) => {
      markMoveStarted = resolve;
    });
    alpha.onMoveStarted = () => markMoveStarted();

    const moving = harness.store.getState().moveSession("a1", "D:\\moved");
    await moveStarted;

    harness.useBackend("beta");
    await harness.store.getState().resetBackend();
    expect(ids(harness.store)).toEqual(["b1"]);

    releaseMove();
    await moving;

    expect(ids(harness.store)).toEqual(["b1"]);
    expect(harness.store.getState().error).toBeNull();
  });

  it("ignores updates from a replaced connection of the same backend", async () => {
    const harness = switchHarness();
    await harness.store.getState().init();
    await harness.store.getState().openSession("a1");
    const oldConnection = harness.createdFor("alpha")[0] as BackendConnection;
    const itemsBefore = harness.store.getState().items.map((item) => item.id);

    await harness.store.getState().resetBackend();
    const newConnection = harness.createdFor("alpha")[1] as BackendConnection;
    expect(newConnection).not.toBe(oldConnection);
    oldConnection.emitUpdate("a1", "stale-from-old-connection");

    const texts = harness.store
      .getState()
      .items.map((item) => ("text" in item ? item.text : ""));
    expect(texts.join("\n")).not.toContain("stale-from-old-connection");
    expect(harness.store.getState().items.map((item) => item.id)).toEqual(
      itemsBefore,
    );
  });

  it("ignores a late newSession success after switching backends", async () => {
    const harness = switchHarness();
    await harness.store.getState().init();
    const alpha = harness.createdFor("alpha")[0] as BackendConnection;
    let release!: () => void;
    alpha.newSessionGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    alpha.onNewSessionStarted = started;

    const creating = harness.store.getState().newSession();
    await startedPromise;
    harness.useBackend("beta");
    await harness.store.getState().resetBackend();
    expect(harness.store.getState().currentId).toBeNull();
    release();
    await creating;

    expect(harness.store.getState().currentId).not.toBe("alpha-new");
    expect(harness.store.getState().status).toBe("ready");
    expect(harness.store.getState().error).toBeNull();
    await Promise.resolve();
    expect(alpha.deleted).toContain("alpha-new");
  });

  it("ignores a late newSession failure after switching backends", async () => {
    const harness = switchHarness();
    await harness.store.getState().init();
    const alpha = harness.createdFor("alpha")[0] as BackendConnection;
    let release!: () => void;
    alpha.newSessionGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    alpha.newSessionError = new Error("late alpha failure");
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    alpha.onNewSessionStarted = started;

    const creating = harness.store.getState().newSession();
    await startedPromise;
    harness.useBackend("beta");
    await harness.store.getState().resetBackend();
    release();
    await creating;

    expect(harness.store.getState().status).toBe("ready");
    expect(harness.store.getState().error).toBeNull();
  });

  it("tears down an open side chat on the outgoing connection", async () => {
    const harness = switchHarness();
    await harness.store.getState().init();
    await harness.store.getState().openSession("a1");
    await harness.store.getState().openSideChat();

    const alpha = harness.createdFor("alpha")[0];
    expect(harness.store.getState().sideChat?.sessionId).toBe("a1-fork");
    expect(window.localStorage.getItem("zoder.sideChat.session")).toBe(
      "a1-fork",
    );

    harness.useBackend("beta");
    await harness.store.getState().resetBackend();

    expect(alpha.cancelled).toEqual(["a1-fork"]);
    expect(alpha.deleted).toEqual(["a1-fork"]);
    expect(harness.store.getState().sideChat).toBeNull();
    expect(window.localStorage.getItem("zoder.sideChat.session")).toBeNull();
    expect(ids(harness.store)).toEqual(["b1"]);
  });

  it("resets without dialing a backend whose connection already dropped", async () => {
    const harness = switchHarness();
    await harness.store.getState().init();
    await harness.store.getState().openSession("a1");
    await harness.store.getState().openSideChat();
    const alpha = harness.createdFor("alpha")[0];
    expect(harness.store.getState().sideChat?.sessionId).toBe("a1-fork");

    alpha.drop();
    expect(harness.store.getState().sideChat?.sessionId).toBe("a1-fork");

    harness.useBackend("beta");
    await harness.store.getState().resetBackend();

    expect(harness.createdFor("beta")).toHaveLength(1);
    expect(harness.store.getState().sideChat).toBeNull();
    expect(window.localStorage.getItem("zoder.sideChat.session")).toBeNull();
    expect(ids(harness.store)).toEqual(["b1"]);
  });
});
