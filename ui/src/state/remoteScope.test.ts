import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionNotification } from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import { loadWorkspace, saveWorkspace } from "../workspace";
import { createAppStore } from "./store";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(
    async (_command: string, ..._args: unknown[]): Promise<unknown> => undefined,
  ),
}));

// `connectRemote` refuses to dial on a non-desktop runtime, so the harness has to
// claim Tauri or every assertion below would pass for the wrong reason.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: () => true,
}));

class DeadConnection implements AcpConnection {
  async initialize() {
    return { protocolVersion: 1 };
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
  async listTools() {
    return [] as never;
  }
  onSessionUpdate(_handler: (notification: SessionNotification) => void) {}
  onPermissionRequest() {}
  onClosed() {}
  close() {}
}

const LOCAL = "C:\\Users\\dev\\local-project";

function harness() {
  const store = createAppStore(async () => new DeadConnection(), {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: LOCAL,
  });
  store.setState({ workspaceScope: "local", workspace: LOCAL });
  return store;
}

function calls(command: string): unknown[][] {
  return invokeMock.mock.calls.filter(([name]) => name === command);
}

beforeEach(() => {
  // The persistence assertions read `zoder.workspace` back, so a slot left over
  // from an earlier case would hide the very overwrite they look for. The seed write
  // is what makes "unchanged" mean something: with nothing stored, a fallback would
  // satisfy the assertion on its own.
  localStorage.clear();
  saveWorkspace(LOCAL, "bundled", "local");
});

afterEach(() => {
  invokeMock.mockReset();
});

describe("remote scope handover", () => {
  it("enters the remote scope on the path the backend returned", async () => {
    // FR-005: entering remote is unconditional, and the directory comes from
    // `remote_connect`'s answer rather than from the profile, which may have been
    // edited without ever being connected.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/project/from-server";
      return undefined;
    });
    const store = harness();

    await expect(store.getState().connectRemote("dev")).resolves.toBe(true);

    const state = store.getState();
    expect(state.remoteState).toBe("connected");
    expect(state.workspaceScope).toBe("remote");
    expect(state.workspace).toBe("/srv/project/from-server");
  });

  it("gives the workspace back to local on disconnect", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/project/from-server";
      return undefined;
    });
    const store = harness();
    await store.getState().connectRemote("dev");
    expect(store.getState().workspaceScope).toBe("remote");

    await store.getState().disconnectRemote();

    const state = store.getState();
    expect(state.remoteState).toBe("idle");
    expect(state.workspaceScope).toBe("local");
    expect(state.workspace).toBe(LOCAL);
  });

  it("follows an idle event back to local even without a disconnect call", async () => {
    // The Rust side can drop the session on its own; `remote://changed` is the only
    // notice a window with a live session gets, and the scope must not stay pinned to a
    // remote directory whose ssh child is gone (FR-011).
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/project/from-server";
      return undefined;
    });
    const store = harness();
    await store.getState().connectRemote("dev");

    store.getState().applyRemoteStatus({ state: "idle" });

    expect(store.getState().workspaceScope).toBe("local");
    expect(store.getState().remoteState).toBe("idle");
  });

  it("disconnects the previous session before dialling another", async () => {
    // AC-002 / AC-012 care about this order specifically: reconnecting without
    // letting go first leaves the old ssh.exe alive past its authorised session.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/one";
      return undefined;
    });
    const store = harness();
    await store.getState().connectRemote("one");
    // The argument, not just the command name: a dial that reaches `remote_connect`
    // carrying the *other* profile's id would leave the new session's label, path and
    // supervisor all pointing at a host the user did not pick.
    expect(calls("remote_connect").map(([, args]) => args)).toEqual([
      { profileId: "one" },
    ]);
    invokeMock.mockClear();
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/two";
      return undefined;
    });

    await store.getState().connectRemote("two");

    const names = invokeMock.mock.calls.map(([name]) => name);
    expect(names.indexOf("remote_disconnect")).toBeLessThan(
      names.indexOf("remote_connect"),
    );
    expect(calls("remote_connect").map(([, args]) => args)).toEqual([
      { profileId: "two" },
    ]);
    expect(store.getState().workspace).toBe("/srv/two");
    expect(calls("remote_disconnect")).toHaveLength(1);
  });

  it("never paints a raw stderr rejection as the reason", async () => {
    // NFR-005. The rejection string has to stay out both before and after the
    // classified event lands: the fallback is deliberately contentless and the event
    // is the only thing allowed to fill in details. Driving the event as well is what
    // makes this falsifiable — asserting on the rejection alone stays green even with
    // the whole event channel deleted, which is the hole this test used to have.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") {
        throw new Error("Permission denied (publickey,password). /home/dev/.ssh/id_ed25519");
      }
      return undefined;
    });
    const store = harness();

    await expect(store.getState().connectRemote("dev")).resolves.toBe(false);

    const afterRejection = JSON.stringify(store.getState().remoteError);
    expect(afterRejection).not.toContain("id_ed25519");
    expect(afterRejection).not.toContain("Permission denied");
    expect(store.getState().remoteState).toBe("error");

    store.getState().applyRemoteStatus({
      state: "error",
      profileId: "dev",
      errorType: "auth_failed",
      errorDetails: "Permission denied (publickey,password).",
    });

    const state = store.getState();
    expect(state.remoteError).toEqual({
      type: "auth_failed",
      details: "Permission denied (publickey,password).",
      reason: null,
    });
    expect(state.workspaceScope).toBe("local");
  });

  it("keeps the local workspace out of the persisted slot while remote", async () => {
    // FR-011 / AC-011. `zoder.workspace` is keyed by backend id alone, so writing the
    // remote path into it survives the session: the next boot comes back in local
    // scope — the ssh child died with the app — with no `localWorkspaceBeforeRemote`
    // left in memory, and opens the remote path as a local directory.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/project/from-server";
      return undefined;
    });
    const store = harness();

    await store.getState().connectRemote("dev");

    expect(store.getState().workspace).toBe("/srv/project/from-server");
    expect(loadWorkspace(LOCAL, "bundled", "local")).toBe(LOCAL);
  });

  it("hands the remote session over when a local path is set underneath it", async () => {
    // FR-011. Every `setWorkspace` caller brings a *local* path (folder picker,
    // recent project, new project), and the panels gate on scope rather than path —
    // so without the handover a real folder renders read-only and the remote row
    // names a directory it is not serving.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/project/from-server";
      // `setWorkspace` asks for the folder's trust before it switches, and an
      // unanswered prompt is a promise that never settles.
      if (command === "workspace_trust_status") return "trusted";
      return undefined;
    });
    const store = harness();
    await store.getState().connectRemote("dev");
    invokeMock.mockClear();

    await store.getState().setWorkspace("D:\\other\\project");

    expect(calls("remote_disconnect").length).toBeGreaterThan(0);
    const state = store.getState();
    expect(state.workspaceScope).toBe("local");
    expect(state.remoteState).toBe("idle");
    expect(state.workspace).toBe("D:\\other\\project");
  });

  it("leaves an SSH backend alone when a workspace is picked in remote scope", async () => {
    // The handover above must key on a *feature* session, not on the scope. Rust
    // derives `workspaceScope` from the active backend's kind (`bootstrap()` builds
    // `workspace_scope` that way), so an SSH backend rests in "remote" permanently with
    // `remoteState` still `idle` — and its supervisor, stored by the SSH branch of
    // `apply_external_locked`, sits in the very slot `remote_disconnect` empties (its
    // `take_proxy()` and the `remote_ssh_child` take). Gating on scope silently
    // killed the user's live backend whenever they opened another folder.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "workspace_trust_status") return "trusted";
      return undefined;
    });
    const store = harness();
    store.setState({ workspaceScope: "remote", workspace: "/srv/backend-ws" });

    await store.getState().setWorkspace("D:\\other\\project");

    expect(calls("remote_disconnect")).toHaveLength(0);
    expect(store.getState().remoteState).toBe("idle");
  });

  it("keeps a live SSH backend when a remote session is dialled over it", async () => {
    // The same conflation the handover above fixes, in the other direction:
    // `connectRemote` used to pre-emptively `remote_disconnect` whenever the scope
    // read "remote", and for an SSH backend that stops the supervisor
    // `remote_disconnect` takes out of `remote_ssh_child`. Dialling a session must only
    // release a session.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/feature";
      return undefined;
    });
    const store = harness();
    store.setState({ workspaceScope: "remote", workspace: "/srv/backend-ws" });
    invokeMock.mockClear();

    await expect(store.getState().connectRemote("dev")).resolves.toBe(true);

    expect(calls("remote_disconnect")).toHaveLength(0);
    expect(store.getState().remoteState).toBe("connected");
  });

  it("hands the scope back to the backend it was borrowed from", async () => {
    // Releasing must restore what was there, not assume it was local. A backend
    // user's pre-dial scope is already "remote"; writing "local" would unlock the
    // write panels against a directory the backend is still serving.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return "/srv/feature";
      return undefined;
    });
    const store = harness();
    store.setState({ workspaceScope: "remote", workspace: "/srv/backend-ws" });
    await store.getState().connectRemote("dev");
    expect(store.getState().workspace).toBe("/srv/feature");

    await store.getState().disconnectRemote();

    const state = store.getState();
    expect(state.workspaceScope).toBe("remote");
    expect(state.workspace).toBe("/srv/backend-ws");
  });

  it("leaves an SSH backend's scope alone when an idle event has no session", async () => {
    // Rust can report `idle` at any time, and for a backend-derived scope the
    // handback has nothing to undo — the claim was never ours.
    const store = harness();
    store.setState({ workspaceScope: "remote", workspace: "/srv/backend-ws" });

    store.getState().applyRemoteStatus({ state: "idle" });

    expect(store.getState().workspaceScope).toBe("remote");
    expect(store.getState().workspace).toBe("/srv/backend-ws");
  });

  it("leaves the scope untouched when the dial is refused before spawning", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") throw new Error("后端配置已变更，请重新确认信任");
      return undefined;
    });
    const store = harness();

    await expect(store.getState().connectRemote("dev")).resolves.toBe(false);

    expect(store.getState().workspaceScope).toBe("local");
    expect(store.getState().workspace).toBe(LOCAL);
  });

  // ---- T017c: the dial the user cancelled (FR-002, AC-002) -------------------

  it("settles a cancelled dial on idle with no error tag", async () => {
    // AC-002. `remote_connect`'s rejection and the `set_remote_state(Idle)` emit
    // have no guaranteed arrival order on this side, so this drives the losing
    // one: the rejection lands and no event ever follows it. Without the cancel
    // marker the catch would paint the idle Rust just settled as error/unknown —
    // a banner saying nothing failed.
    let rejectDial: (error: unknown) => void = () => {};
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") {
        return new Promise<string>((_resolve, reject) => {
          rejectDial = reject;
        });
      }
      if (command === "backend_test_cancel") {
        rejectDial(new Error("backend start cancelled"));
        return undefined;
      }
      return undefined;
    });
    const store = harness();
    const dial = store.getState().connectRemote("dev");

    await store.getState().cancelRemoteConnect();
    await expect(dial).resolves.toBe(false);

    const state = store.getState();
    expect(state.remoteState).toBe("idle");
    expect(state.remoteError).toBeNull();
  });

  it("raises the cancel without authoring a state of its own", async () => {
    // Rust is the only writer of the connection state. The store may remember the
    // click and reach the command; it may not switch to idle on its own, because a
    // dial that ignores the cancel (already past its last check) would then be
    // reported as closed while its ssh child is live.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return new Promise(() => {});
      return undefined;
    });
    const store = harness();
    void store.getState().connectRemote("dev");

    await store.getState().cancelRemoteConnect();

    expect(calls("backend_test_cancel")).toHaveLength(1);
    expect(store.getState().remoteState).toBe("connecting");
    expect(store.getState().remoteError).toBeNull();
  });

  it("keeps reporting a failure nobody cancelled as an error", async () => {
    // The other side of the same catch: the cancel marker must not turn into a
    // blanket excuse that swallows real dials. Never cancelled, no event arrives,
    // so the contentless fallback is still the only thing the user can see.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") {
        throw new Error("SSH 连接失败，子进程提前退出");
      }
      return undefined;
    });
    const store = harness();

    await expect(store.getState().connectRemote("dev")).resolves.toBe(false);

    const state = store.getState();
    expect(calls("backend_test_cancel")).toHaveLength(0);
    expect(state.remoteState).toBe("error");
    expect(state.remoteError).toEqual({
      type: "unknown",
      details: null,
      reason: null,
    });
  });

  it("keeps a classified error the cancel did not erase", async () => {
    // `remote_connect` emits the failure before it rejects, so a raised cancel can be
    // answered by an already-classified cause (the child died first). The marker must
    // not overwrite that — the banner is where the user learns why nothing connected.
    let rejectDial: (error: unknown) => void = () => {};
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") {
        return new Promise<string>((_resolve, reject) => {
          rejectDial = reject;
        });
      }
      if (command === "backend_test_cancel") {
        // Deferred so the event genuinely lands first, as it does on a real dial.
        setTimeout(() => {
          store.getState().applyRemoteStatus({
            state: "error",
            profileId: "dev",
            errorType: "auth_failed",
            errorDetails: "Permission denied (publickey).",
          });
          rejectDial(new Error("backend start cancelled"));
        }, 0);
        return undefined;
      }
      return undefined;
    });
    const store = harness();
    const dial = store.getState().connectRemote("dev");

    await store.getState().cancelRemoteConnect();
    await dial;

    const state = store.getState();
    expect(state.remoteState).toBe("error");
    expect(state.remoteError?.type).toBe("auth_failed");
  });

  it("issues no cancel command when no dial is in flight", async () => {
    // The shared slot is single-shot and the probe registers in it too, so a
    // cancel raised outside `connecting` would spend the next run's only handle.
    invokeMock.mockImplementation(async () => undefined);
    const store = harness();

    await store.getState().cancelRemoteConnect();
    expect(calls("backend_test_cancel")).toHaveLength(0);

    store.setState({ remoteState: "connected", remoteProfileId: "dev" });
    await store.getState().cancelRemoteConnect();
    expect(calls("backend_test_cancel")).toHaveLength(0);
    expect(store.getState().remoteState).toBe("connected");
  });

  it("lets a swallowed cancel be raised again", async () => {
    // Review F2. `backend_test_cancel` takes the flag out of the slot, so a repeat
    // raise is a no-op on the Rust side — but a cancel that arrives *before*
    // `remote_connect` registers (bootstrap.rs's `register_test_cancel()`) raises
    // nothing for this dial at all, and the user's only way out is to press again.
    // A once-per-dial guard turns that race into a UI frozen on `connecting` until
    // the connect timeout, which is the failure this slice exists to prevent.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") return new Promise(() => {});
      return undefined;
    });
    const store = harness();
    void store.getState().connectRemote("dev");

    await store.getState().cancelRemoteConnect();
    await store.getState().cancelRemoteConnect();

    expect(calls("backend_test_cancel")).toHaveLength(2);
    // Still no authorship of the state: the retry may raise, not settle.
    expect(store.getState().remoteState).toBe("connecting");
    expect(store.getState().remoteError).toBeNull();
  });

  it("clears the dialled profile when the cancelled dial settles on idle", async () => {
    // Review F9. The fallback mirrors Rust's `Idle` arm, and leaving the id of a
    // session nobody holds standing there is a half-written state: the row would
    // keep claiming to be the dialled one. Nothing downstream reads it today
    // (`remoteBrowseProfileId` also requires `connected`), so this is settledness
    // rather than a leak — which is exactly why it needs its own assertion.
    let rejectDial: (error: unknown) => void = () => {};
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "remote_connect") {
        return new Promise<string>((_resolve, reject) => {
          rejectDial = reject;
        });
      }
      if (command === "backend_test_cancel") {
        rejectDial(new Error("backend start cancelled"));
        return undefined;
      }
      return undefined;
    });
    const store = harness();
    const dial = store.getState().connectRemote("dev");
    expect(store.getState().remoteProfileId).toBe("dev");

    await store.getState().cancelRemoteConnect();
    await expect(dial).resolves.toBe(false);

    const state = store.getState();
    expect(state.remoteState).toBe("idle");
    expect(state.remoteError).toBeNull();
    expect(state.remoteProfileId).toBeNull();
  });
});
