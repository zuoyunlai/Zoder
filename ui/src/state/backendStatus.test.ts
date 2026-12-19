import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AcpConnection } from "../acp/connection";
import type { Bootstrap } from "../bootstrap";
import { createAppStore, type BackendStatus } from "./store";

class StatusConnection implements AcpConnection {
  closed = false;

  constructor(readonly id: string) {}

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return { sessions: [{ sessionId: `${this.id}-s1`, cwd: "C:\\work" }] };
  }
  async newSession() {
    return { sessionId: `${this.id}-new` } as never;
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
  onSessionUpdate() {}
  onPermissionRequest() {}
  onClosed() {}
  close() {
    this.closed = true;
  }
}

const BOOTSTRAP: Bootstrap = {
  acpUrl: "ws://127.0.0.1:1/acp",
  token: "token",
  cwd: "C:\\work",
  backendId: "prod",
  backendKind: "stdio",
  generation: 1,
};

const READY_1: BackendStatus = {
  generation: 1,
  activeId: "prod",
  kind: "stdio",
  state: "ready",
};

function statusHarness() {
  const created: StatusConnection[] = [];
  const store = createAppStore(
    async () => {
      const connection = new StatusConnection(`conn${created.length + 1}`);
      created.push(connection);
      return connection;
    },
    async () => BOOTSTRAP,
  );
  return { store, created };
}

const ids = (store: ReturnType<typeof statusHarness>["store"]) =>
  store.getState().sessions.map((session) => session.sessionId);

/**
 * Records every `resetBackend()` the store actually starts.
 *
 * `applyBackendStatus` hands the reset to `void get().resetBackend()`, so the
 * promise the production path discards is invisible to the test — and a fixed
 * 0ms tick is only a guess about how many turns that promise needs before it
 * would show up. Wrapping the state entry hands the test the real promises
 * instead: a negative case can assert that none was ever started (nothing left in
 * flight, so nothing can still surprise the assertions), and a positive case can
 * await exactly the work it started rather than a wall-clock budget.
 */
function trackResets(store: ReturnType<typeof statusHarness>["store"]) {
  const started: Promise<void>[] = [];
  const original = store.getState().resetBackend;
  store.setState({
    resetBackend: () => {
      const pending = original();
      started.push(pending);
      return pending;
    },
  });
  return started;
}

describe("backend runtime status", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("records the first runtime without resetting the backend", async () => {
    const { store, created } = statusHarness();
    await store.getState().init();
    expect(created).toHaveLength(1);
    const loadedSessions = store.getState().sessions;
    const resets = trackResets(store);

    store.getState().applyBackendStatus(READY_1);

    expect(store.getState().backendStatus).toEqual(READY_1);
    // The first runtime is not a replacement, so no reset was ever started: there
    // is no promise in flight that could still grow `created` or swap `sessions`.
    expect(resets).toHaveLength(0);
    expect(created).toHaveLength(1);
    expect(store.getState().sessions).toBe(loadedSessions);
    expect(ids(store)).toEqual(["conn1-s1"]);
    expect(created[0].closed).toBe(false);
  });

  it("ignores a repeated status for the same runtime", async () => {
    const { store, created } = statusHarness();
    await store.getState().init();
    const loadedSessions = store.getState().sessions;
    const resets = trackResets(store);

    store.getState().applyBackendStatus(READY_1);
    store.getState().applyBackendStatus({ ...READY_1 });

    // Same runtime key twice: neither status starts a reset, so the second one
    // has nothing pending behind it either.
    expect(resets).toHaveLength(0);
    expect(created).toHaveLength(1);
    expect(store.getState().sessions).toBe(loadedSessions);
    expect(ids(store)).toEqual(["conn1-s1"]);
    expect(created[0].closed).toBe(false);
  });

  it("surfaces an error without resetting the backend", async () => {
    const { store, created } = statusHarness();
    await store.getState().init();
    store.getState().applyBackendStatus(READY_1);
    const resets = trackResets(store);

    const failed: BackendStatus = {
      generation: 2,
      activeId: "prod",
      kind: "stdio",
      state: "error",
      reason: "handshake failed",
    };
    store.getState().applyBackendStatus(failed);

    expect(store.getState().backendStatus).toEqual(failed);
    // An `error` status is banner-only (FR-015): no reset was started, so the
    // connection assertions below are not racing a teardown that has not landed.
    expect(resets).toHaveLength(0);
    expect(created).toHaveLength(1);
    expect(ids(store)).toEqual(["conn1-s1"]);
    expect(created[0].closed).toBe(false);
  });

  it("resets the backend when a new generation becomes ready", async () => {
    const { store, created } = statusHarness();
    await store.getState().init();
    store.getState().applyBackendStatus(READY_1);
    const first = created[0];

    store.getState().applyBackendStatus({ ...READY_1, generation: 2 });
    expect(store.getState().backendStatus?.generation).toBe(2);
    await vi.waitFor(() => expect(created).toHaveLength(2));
    await vi.waitFor(() => expect(ids(store)).toEqual(["conn2-s1"]));

    expect(first.closed).toBe(true);
    expect(store.getState().currentId).toBeNull();
  });

  it("resets the backend when the incarnation changes with the same generation (P0 T004)", async () => {
    const { store, created } = statusHarness();
    await store.getState().init();
    store.getState().applyBackendStatus({ ...READY_1, incarnation: 1 });
    const first = created[0];

    store.getState().applyBackendStatus({ ...READY_1, incarnation: 2 });
    expect(store.getState().backendStatus?.incarnation).toBe(2);
    await vi.waitFor(() => expect(created).toHaveLength(2));
    await vi.waitFor(() => expect(ids(store)).toEqual(["conn2-s1"]));
    expect(first.closed).toBe(true);
  });

  it("attributes an error only to the thread of the failing backend (P1 T014)", async () => {
    const { store, created } = statusHarness();
    await store.getState().init();
    await store.getState().newSession();
    const threadId = store.getState().currentThreadId;
    expect(threadId).toBeTruthy();

    store.getState().applyBackendStatus({
      ...READY_1,
      state: "error",
      reason: "外部后端已退出",
    });
    expect(store.getState().threadErrors[threadId!]).toBe("外部后端已退出");

    // An error for another backend must not touch this thread.
    store.getState().applyBackendStatus({
      ...READY_1,
      activeId: "other",
      state: "error",
      reason: "other dead",
    });
    expect(store.getState().threadErrors[threadId!]).toBe("外部后端已退出");

    // No silent fallback/restart: the connection factory never ran again.
    expect(created).toHaveLength(1);
    store.getState().applyBackendStatus({ ...READY_1, state: "ready" });
    expect(store.getState().threadErrors[threadId!]).toBeUndefined();
  });

  it("resets once when an errored generation later becomes ready", async () => {
    const { store, created } = statusHarness();
    await store.getState().init();
    store.getState().applyBackendStatus(READY_1);
    const first = created[0];
    const resets = trackResets(store);

    store.getState().applyBackendStatus({
      generation: 2,
      activeId: "prod",
      kind: "stdio",
      state: "error",
      reason: "handshake failed",
    });
    // The error must not have consumed the generation: no reset was started, so
    // `created` cannot grow a tick from now either.
    expect(resets).toHaveLength(0);
    expect(created).toHaveLength(1);

    store.getState().applyBackendStatus({ ...READY_1, generation: 2 });
    await vi.waitFor(() => expect(ids(store)).toEqual(["conn2-s1"]));
    // Await exactly the resets the store started instead of a wall-clock budget:
    // a second one would be in this list and would be awaited too, so "twice"
    // can no longer hide behind a tick that ended before it reached the factory.
    await Promise.all(resets);

    expect(resets).toHaveLength(1);
    expect(created).toHaveLength(2);
    expect(first.closed).toBe(true);
  });

  it("ignores a mid-switch starting snapshot for another runtime", async () => {
    const { store, created } = statusHarness();
    await store.getState().init();
    store.getState().applyBackendStatus(READY_1);
    const loadedSessions = store.getState().sessions;
    const first = created[0];
    const resets = trackResets(store);

    // `backend_save`/`backend_delete` can report the new target with the old
    // generation while the switch is still dialing.
    store.getState().applyBackendStatus({
      generation: 1,
      activeId: "dev",
      kind: "websocket",
      state: "starting",
    });

    expect(store.getState().backendStatus?.state).toBe("starting");
    // A `starting` snapshot is not evidence of a replacement: nothing was started,
    // so nothing is still pending behind these assertions.
    expect(resets).toHaveLength(0);
    expect(created).toHaveLength(1);
    expect(store.getState().sessions).toBe(loadedSessions);
    expect(first.closed).toBe(false);
  });
});
