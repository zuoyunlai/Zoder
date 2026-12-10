import { describe, expect, it, vi } from "vitest";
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

class ReconnectConnection implements AcpConnection {
  listCalls = 0;
  private closedHandler: (() => void) | null = null;

  constructor(private readonly sessionIds: string[]) {}

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    this.listCalls += 1;
    return { sessions: this.sessionIds.map((sessionId) => ({ sessionId })) };
  }
  async loadSession() {
    return {} as never;
  }
  async newSession() {
    return { sessionId: "new" } as never;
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
  onSessionUpdate() {}
  onPermissionRequest() {}
  onClosed(handler: () => void) {
    this.closedHandler = handler;
  }
  close() {}
  drop() {
    this.closedHandler?.();
  }
}

const RECONNECT_WINDOW_MS = [1000, 3000, 6000, 12000, 20000].reduce(
  (total, delay) => total + delay,
  0,
);

/** Drains every scheduled reconnect attempt, including the one that gives up. */
async function advanceReconnect(): Promise<void> {
  for (let pass = 0; pass < 3; pass += 1) {
    await vi.advanceTimersByTimeAsync(RECONNECT_WINDOW_MS + 1);
  }
}

function restartCalls(): unknown[][] {
  return invokeMock.mock.calls.filter(
    ([command]) => command === "restart_backend",
  );
}

function sessionIds(store: ReturnType<typeof createAppStore>): string[] {
  return store.getState().sessions.map((session) => session.sessionId);
}

const LOCAL_BOOT: Bootstrap = {
  acpUrl: "ws://127.0.0.1:1/acp",
  token: "ticket",
  cwd: "C:\\",
  backendId: "local",
  backendKind: "stdio",
  generation: 1,
};

describe("backend-aware reconnect", () => {
  it("never restarts an external backend while reconnecting", async () => {
    vi.useFakeTimers();
    try {
      invokeMock.mockClear();
      let calls = 0;
      const first = new ReconnectConnection(["s1"]);
      const store = createAppStore(
        async () => {
          calls += 1;
          if (calls === 1) return first;
          throw new Error("down");
        },
        async () => ({ ...LOCAL_BOOT }),
      );

      await store.getState().init();
      expect(store.getState().status).toBe("ready");

      first.drop();
      await advanceReconnect();

      // FR-015: an external backend is never restarted silently; the loop only
      // redials its own upstream and then surfaces the failure.
      expect(restartCalls()).toHaveLength(0);
      expect(store.getState().status).toBe("error");
      expect(store.getState().error).toBe("连接已断开，请重连");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a failed bootstrap read from restarting an external backend", async () => {
    vi.useFakeTimers();
    try {
      invokeMock.mockClear();
      let calls = 0;
      let bootCalls = 0;
      const first = new ReconnectConnection(["s1"]);
      const store = createAppStore(
        async () => {
          calls += 1;
          if (calls === 1) return first;
          throw new Error("down");
        },
        async () => {
          bootCalls += 1;
          // The one successful read happens during init; every reconnect read
          // fails, which used to make the backend look bundled.
          if (bootCalls > 1) throw new Error("bootstrap unavailable");
          return { ...LOCAL_BOOT };
        },
      );

      await store.getState().init();
      expect(store.getState().status).toBe("ready");
      expect(bootCalls).toBe(1);

      first.drop();
      await advanceReconnect();

      // FR-015: the cached kind keeps the external backend external, so the
      // bundled restart path is never invoked.
      expect(restartCalls()).toHaveLength(0);
      expect(store.getState().status).toBe("error");
      expect(bootCalls).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still restarts the bundled sidecar once per reconnect cycle", async () => {
    vi.useFakeTimers();
    try {
      invokeMock.mockClear();
      let calls = 0;
      const first = new ReconnectConnection(["s1"]);
      const store = createAppStore(
        async () => {
          calls += 1;
          if (calls === 1) return first;
          throw new Error("down");
        },
        async () => ({
          acpUrl: "ws://127.0.0.1:1/acp",
          token: "ticket",
          cwd: "C:\\",
        }),
      );

      await store.getState().init();
      expect(store.getState().status).toBe("ready");

      first.drop();
      await advanceReconnect();

      // The bundled retry lives on: one restart for the whole failing cycle.
      expect(restartCalls()).toHaveLength(1);
      expect(store.getState().status).toBe("error");
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a reconnect that lands after the backend generation moved", async () => {
    vi.useFakeTimers();
    try {
      invokeMock.mockClear();
      let calls = 0;
      let generation = 1;
      const first = new ReconnectConnection(["s1"]);
      const stale = new ReconnectConnection(["s2"]);
      const store = createAppStore(
        async () => {
          calls += 1;
          if (calls === 1) return first;
          // A switch to another backend landed while this reconnect dialed.
          generation = 2;
          return stale;
        },
        async () => ({ ...LOCAL_BOOT, generation }),
      );

      await store.getState().init();
      expect(sessionIds(store)).toEqual(["s1"]);

      first.drop();
      await advanceReconnect();

      // TECH.md:107: the attempt belongs to generation 1 and is discarded
      // before any state write — no `ready`, no session list, no reload.
      expect(store.getState().status).not.toBe("ready");
      expect(sessionIds(store)).toEqual(["s1"]);
      expect(store.getState().currentId).toBeNull();
      expect(stale.listCalls).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies a reconnect that stays on the same generation", async () => {
    vi.useFakeTimers();
    try {
      invokeMock.mockClear();
      let calls = 0;
      const first = new ReconnectConnection(["s1"]);
      const second = new ReconnectConnection(["s2"]);
      const store = createAppStore(
        async () => {
          calls += 1;
          return calls === 1 ? first : second;
        },
        async () => ({ ...LOCAL_BOOT }),
      );

      await store.getState().init();
      expect(sessionIds(store)).toEqual(["s1"]);

      first.drop();
      await advanceReconnect();

      expect(store.getState().status).toBe("ready");
      expect(sessionIds(store)).toEqual(["s2"]);
      expect(second.listCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
