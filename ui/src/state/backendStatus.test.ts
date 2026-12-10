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

describe("backend runtime status", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("records the first runtime without resetting the backend", async () => {
    const { store, created } = statusHarness();
    await store.getState().init();
    expect(created).toHaveLength(1);
    const loadedSessions = store.getState().sessions;

    store.getState().applyBackendStatus(READY_1);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(store.getState().backendStatus).toEqual(READY_1);
    expect(created).toHaveLength(1);
    expect(store.getState().sessions).toBe(loadedSessions);
    expect(ids(store)).toEqual(["conn1-s1"]);
    expect(created[0].closed).toBe(false);
  });

  it("ignores a repeated status for the same runtime", async () => {
    const { store, created } = statusHarness();
    await store.getState().init();
    const loadedSessions = store.getState().sessions;

    store.getState().applyBackendStatus(READY_1);
    store.getState().applyBackendStatus({ ...READY_1 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(created).toHaveLength(1);
    expect(store.getState().sessions).toBe(loadedSessions);
    expect(ids(store)).toEqual(["conn1-s1"]);
    expect(created[0].closed).toBe(false);
  });

  it("surfaces an error without resetting the backend", async () => {
    const { store, created } = statusHarness();
    await store.getState().init();
    store.getState().applyBackendStatus(READY_1);

    const failed: BackendStatus = {
      generation: 2,
      activeId: "prod",
      kind: "stdio",
      state: "error",
      reason: "handshake failed",
    };
    store.getState().applyBackendStatus(failed);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(store.getState().backendStatus).toEqual(failed);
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

  it("resets once when an errored generation later becomes ready", async () => {
    const { store, created } = statusHarness();
    await store.getState().init();
    store.getState().applyBackendStatus(READY_1);
    const first = created[0];

    store.getState().applyBackendStatus({
      generation: 2,
      activeId: "prod",
      kind: "stdio",
      state: "error",
      reason: "handshake failed",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(created).toHaveLength(1);

    store.getState().applyBackendStatus({ ...READY_1, generation: 2 });
    await vi.waitFor(() => expect(ids(store)).toEqual(["conn2-s1"]));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The error must not have consumed the generation, and the ready must not
    // have reset twice.
    expect(created).toHaveLength(2);
    expect(first.closed).toBe(true);
  });

  it("ignores a mid-switch starting snapshot for another runtime", async () => {
    const { store, created } = statusHarness();
    await store.getState().init();
    store.getState().applyBackendStatus(READY_1);
    const loadedSessions = store.getState().sessions;
    const first = created[0];

    // `backend_save`/`backend_delete` can report the new target with the old
    // generation while the switch is still dialing.
    store.getState().applyBackendStatus({
      generation: 1,
      activeId: "dev",
      kind: "websocket",
      state: "starting",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(store.getState().backendStatus?.state).toBe("starting");
    expect(created).toHaveLength(1);
    expect(store.getState().sessions).toBe(loadedSessions);
    expect(first.closed).toBe(false);
  });
});
