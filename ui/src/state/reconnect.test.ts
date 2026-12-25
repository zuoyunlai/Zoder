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

import { createAppStore, type BackendStatus } from "./store";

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

function invokedCommands(since: number): unknown[][] {
  return invokeMock.mock.calls.slice(since);
}

function invokedCommandNames(since: number): string[] {
  return invokedCommands(since).map(([command]) => String(command));
}

/**
 * Commands that can (re)start a backend process: `restart_backend` dispatches
 * by active kind, and the `backend_*` admin commands go through the switch
 * path, which spawns the bundled sidecar when the target is bundled. This path
 * currently issues none of them — not even the read-only `backend_*` probes
 * (`backend_list`, `backend_status`, …) — so matching every `backend_*` is
 * deliberately conservative: tripping on an unexpected command is the safe
 * direction for FR-015.
 */
function isBackendLifecycle(command: string): boolean {
  return command === "restart_backend" || command.startsWith("backend_");
}

function backendLifecycleCommands(since: number): string[] {
  return invokedCommandNames(since).filter(isBackendLifecycle);
}

function sessionIds(store: ReturnType<typeof createAppStore>): string[] {
  return store.getState().sessions.map((session) => session.sessionId);
}

/** Advances fake timers until `done()` holds, so a re-init that resolves
 * through microtasks is observed without real time. */
async function settleUntil(done: () => boolean): Promise<void> {
  for (let pass = 0; pass < 50 && !done(); pass += 1) {
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(done()).toBe(true);
}

const OK_STATUS: BackendStatus = {
  generation: 1,
  activeId: "local",
  kind: "stdio",
  state: "ready",
};

const LOCAL_BOOT: Bootstrap = {
  acpUrl: "ws://127.0.0.1:1/acp",
  token: "ticket",
  cwd: "C:\\",
  backendId: "local",
  backendKind: "stdio",
  generation: 1,
};

/**
 * Boots an external stdio backend, kills its child and drains the reconnect
 * budget, leaving the store in the FR-015 `error` state. Assumes fake timers.
 */
async function externalFailure() {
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
  expect(store.getState().status).toBe("error");
  return store;
}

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
      const afterInit = invokeMock.mock.calls.length;

      first.drop();
      await advanceReconnect();

      // FR-015: an external backend is never restarted silently; the loop only
      // redials its own upstream and then surfaces the failure.
      expect(restartCalls()).toHaveLength(0);
      expect(store.getState().status).toBe("error");
      expect(store.getState().error).toBe("连接已断开，请重连");

      // Whole-cycle audit: the failing cycle invokes nothing at all, so there
      // is no second command that could start the bundled sidecar. `init`'s own
      // calls are read-only (snapshot_warm, workspace_trust_status,
      // read_workspace_file) and it issues no backend command either.
      expect(invokedCommands(afterInit)).toEqual([]);
      expect(backendLifecycleCommands(0)).toEqual([]);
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

  it("cancels the pending backoff redial when the user takes the connection over", async () => {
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
      expect(calls).toBe(1);

      first.drop();
      // Inside the first backoff window: a redial is armed and none has fired.
      expect(store.getState().status).toBe("connecting");
      expect(calls).toBe(1);

      // The user acts before the backoff elapses. The action owns the
      // connection now, so the armed redial must not fire on top of it.
      await store.getState().newSession();

      // Its own single dial failed, so the failure surfaces — and nothing else
      // has dialed.
      expect(calls).toBe(2);
      expect(store.getState().status).toBe("error");

      // The whole backoff budget elapses with nothing left to fire.
      await advanceReconnect();

      expect(calls).toBe(2);
      expect(store.getState().status).toBe("error");
      expect(restartCalls()).toHaveLength(0);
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

  it("retries an external backend with exactly one restart command", async () => {
    vi.useFakeTimers();
    try {
      const store = await externalFailure();

      const beforeRetry = invokeMock.mock.calls.length;
      await store.getState().retryBackend();

      // FR-015: the user's retry redials the external upstream by kind and
      // sends nothing else — no `backend_select`, no second restart.
      expect(invokedCommands(beforeRetry)).toEqual([["restart_backend"]]);
      // The action must not fake a recovery: the backend reports back through
      // `backend_status`, so the banner stays until then.
      expect(store.getState().status).toBe("error");
      expect(store.getState().backendStatus).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("swallows a failed retry without touching the UI", async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const store = await externalFailure();
      const statusBefore = store.getState().status;
      const sessionsBefore = store.getState().sessions;

      invokeMock.mockRejectedValueOnce(new Error("restart failed"));
      const beforeRetry = invokeMock.mock.calls.length;
      await expect(store.getState().retryBackend()).resolves.toBeUndefined();

      expect(invokedCommands(beforeRetry)).toEqual([["restart_backend"]]);
      expect(store.getState().status).toBe(statusBefore);
      expect(store.getState().sessions).toBe(sessionsBefore);
      // The failure is logged, not surfaced as a second error path.
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining("backend-retry"),
      );
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("switches to the bundled backend only through backend_select", async () => {
    vi.useFakeTimers();
    try {
      const store = await externalFailure();

      const beforeRestore = invokeMock.mock.calls.length;
      await store.getState().switchToBundledBackend();

      // FR-015: the explicit switch is one `backend_select` for the bundled
      // profile; the store never restarts the sidecar behind the user's back.
      expect(invokedCommands(beforeRestore)).toEqual([
        ["backend_select", { id: "bundled" }],
      ]);
      // Rust owns the switch; the UI waits for `backend_status` to move on.
      expect(store.getState().status).toBe("error");
    } finally {
      vi.useRealTimers();
    }
  });

  it("swallows a failed switch to the bundled backend", async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const store = await externalFailure();
      const statusBefore = store.getState().status;
      const sessionsBefore = store.getState().sessions;

      invokeMock.mockRejectedValueOnce(new Error("select failed"));
      const beforeRestore = invokeMock.mock.calls.length;
      await expect(
        store.getState().switchToBundledBackend(),
      ).resolves.toBeUndefined();

      expect(invokedCommands(beforeRestore)).toEqual([
        ["backend_select", { id: "bundled" }],
      ]);
      expect(store.getState().status).toBe(statusBefore);
      expect(store.getState().sessions).toBe(sessionsBefore);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining("backend-switch-bundled"),
      );
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("resets the UI only when the retried external backend comes back ready", async () => {
    vi.useFakeTimers();
    try {
      invokeMock.mockClear();
      let dials = 0;
      let upstreamDown = false;
      const first = new ReconnectConnection(["s1"]);
      const second = new ReconnectConnection(["s2"]);
      const store = createAppStore(
        async () => {
          if (upstreamDown) throw new Error("down");
          dials += 1;
          return dials === 1 ? first : second;
        },
        async () => ({ ...LOCAL_BOOT }),
      );

      await store.getState().init();
      // The first runtime key is latched without a reset (backendStatus.test.ts).
      store.getState().applyBackendStatus(OK_STATUS);
      store.setState({ currentId: "s1" });
      const sessionsBefore = store.getState().sessions;
      const afterInit = invokeMock.mock.calls.length;

      upstreamDown = true;
      first.drop();
      // A crash reports the new runtime generation as errored; the generation
      // change alone must not reset the UI (only a ready snapshot may).
      store.getState().applyBackendStatus({
        generation: 2,
        activeId: "local",
        kind: "stdio",
        state: "error",
        reason: "handshake failed",
      });
      await advanceReconnect();

      // The error surfaces as banner + status, and nothing is reset: sessions,
      // selection and the old connection object survive the failure.
      expect(store.getState().status).toBe("error");
      expect(store.getState().error).toBe("连接已断开，请重连");
      expect(store.getState().backendStatus?.state).toBe("error");
      expect(store.getState().backendStatus?.reason).toBe("handshake failed");
      expect(store.getState().sessions).toBe(sessionsBefore);
      expect(sessionIds(store)).toEqual(["s1"]);
      expect(store.getState().currentId).toBe("s1");
      expect(invokedCommands(afterInit)).toEqual([]);
      expect(dials).toBe(1);

      // The user retries, then the recovered upstream reports itself ready on a
      // new generation.
      upstreamDown = false;
      const beforeRetry = invokeMock.mock.calls.length;
      await store.getState().retryBackend();
      store.getState().applyBackendStatus({ ...OK_STATUS, generation: 2 });
      await settleUntil(() => store.getState().status === "ready");

      // That ready snapshot is what resets the UI (FR-009): the old runtime's
      // sessions and selection are dropped and re-read from the new one.
      expect(store.getState().backendStatus?.generation).toBe(2);
      expect(store.getState().sessions).not.toBe(sessionsBefore);
      expect(sessionIds(store)).toEqual(["s2"]);
      expect(store.getState().currentId).toBeNull();
      expect(second.listCalls).toBe(1);
      expect(dials).toBe(2);

      // The whole retry + resync sequence issued one backend command — the
      // user's retry — and nothing that could start the bundled sidecar.
      expect(backendLifecycleCommands(beforeRetry)).toEqual(["restart_backend"]);
      expect([...new Set(invokedCommandNames(beforeRetry))].sort()).toEqual([
        "read_workspace_file",
        "restart_backend",
        "snapshot_warm",
        "thread_list",
        "workspace_set_active",
        "workspace_trust_status",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never starts the bundled sidecar when an external child is killed (scheduleReconnect, restart_backend, UI reset)", async () => {
    vi.useFakeTimers();
    try {
      invokeMock.mockClear();
      let dials = 0;
      let upstreamDown = false;
      const first = new ReconnectConnection(["s1"]);
      const second = new ReconnectConnection(["s2"]);
      const store = createAppStore(
        async () => {
          if (upstreamDown) throw new Error("down");
          dials += 1;
          return dials === 1 ? first : second;
        },
        async () => ({ ...LOCAL_BOOT }),
      );

      await store.getState().init();
      store.getState().applyBackendStatus(OK_STATUS);
      store.setState({ currentId: "s1" });
      const sessionsBefore = store.getState().sessions;
      const afterInit = invokeMock.mock.calls.length;

      // Killing the external child runs scheduleReconnect: it redials only its
      // own upstream, issues no backend command, and leaves UI state alone.
      upstreamDown = true;
      first.drop();
      await advanceReconnect();
      expect(store.getState().status).toBe("error");
      expect(invokedCommands(afterInit)).toEqual([]);
      expect(backendLifecycleCommands(0)).toEqual([]);
      expect(store.getState().sessions).toBe(sessionsBefore);
      expect(store.getState().currentId).toBe("s1");

      // backend_restart: the user retry sends exactly one restart_backend for
      // the external backend, never backend_select or a bundled sidecar start.
      const beforeRetry = invokeMock.mock.calls.length;
      await store.getState().retryBackend();
      expect(invokedCommands(beforeRetry)).toEqual([["restart_backend"]]);
      expect(store.getState().status).toBe("error");
      expect(store.getState().sessions).toBe(sessionsBefore);
      expect(store.getState().currentId).toBe("s1");

      // UI reset waits for the recovered external runtime to report ready; an
      // error snapshot on a new generation still does not reset it.
      store.getState().applyBackendStatus({
        generation: 2,
        activeId: "local",
        kind: "stdio",
        state: "error",
        reason: "child exited",
      });
      expect(store.getState().sessions).toBe(sessionsBefore);
      expect(store.getState().currentId).toBe("s1");

      upstreamDown = false;
      store.getState().applyBackendStatus({ ...OK_STATUS, generation: 2 });
      await settleUntil(() => store.getState().status === "ready");
      expect(store.getState().backendStatus?.generation).toBe(2);
      expect(sessionIds(store)).toEqual(["s2"]);
      expect(store.getState().currentId).toBeNull();
      expect(second.listCalls).toBe(1);
      expect(dials).toBe(2);

      // Around the whole killing/retry/reset path the only backend lifecycle
      // command is the user's restart_backend; no bundled sidecar path runs.
      expect(backendLifecycleCommands(beforeRetry)).toEqual(["restart_backend"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
