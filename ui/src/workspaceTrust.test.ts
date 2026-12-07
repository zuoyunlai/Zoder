import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PromptResponse,
  SessionNotification,
} from "@agentclientprotocol/sdk";
import type { AcpConnection } from "./acp/connection";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
  isTauriMock: vi.fn(() => true),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

import {
  getWorkspaceTrust,
  listWorkspaceTrust,
  setWorkspaceTrust,
} from "./workspaceTrust";
import { createAppStore } from "./state/store";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

class FakeConnection implements AcpConnection {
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
  async prompt(): Promise<PromptResponse> {
    return { stopReason: "end_turn" } as never;
  }
  async cancel() {}
  async setMode() {
    return {};
  }
  async setConfigOption() {
    return { configOptions: [] };
  }
  onSessionUpdate(_handler: (notification: SessionNotification) => void) {}
  onPermissionRequest() {}
  onClosed() {}
  close() {}
}

function makeStore() {
  return createAppStore(async () => new FakeConnection(), {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\fallback",
  });
}

function mockTrustStatus(status: unknown) {
  invokeMock.mockImplementation(async (command: string) =>
    command === "workspace_trust_status" ? status : undefined,
  );
}

beforeEach(() => {
  localStorage.clear();
  invokeMock.mockReset();
  isTauriMock.mockReturnValue(true);
});

afterEach(() => {
  invokeMock.mockReset();
  isTauriMock.mockReturnValue(true);
});

describe("workspace trust API", () => {
  it("reads the stored trust status", async () => {
    invokeMock.mockResolvedValue("trusted");
    await expect(getWorkspaceTrust("D:\\proj")).resolves.toBe("trusted");
    expect(invokeMock).toHaveBeenCalledWith("workspace_trust_status", {
      workspace: "D:\\proj",
    });

    invokeMock.mockResolvedValue("untrusted");
    await expect(getWorkspaceTrust("D:\\proj")).resolves.toBe("untrusted");
  });

  it("maps null and unknown statuses to null", async () => {
    invokeMock.mockResolvedValue(null);
    await expect(getWorkspaceTrust("D:\\proj")).resolves.toBeNull();

    invokeMock.mockResolvedValue("something-else");
    await expect(getWorkspaceTrust("D:\\proj")).resolves.toBeNull();
  });

  it("writes a trust decision", async () => {
    invokeMock.mockResolvedValue(undefined);
    await setWorkspaceTrust("D:\\proj", true);
    expect(invokeMock).toHaveBeenCalledWith("set_workspace_trust", {
      workspace: "D:\\proj",
      trusted: true,
    });
  });

  it("lists trust entries", async () => {
    const entries = [{ path: "D:\\proj", trust: "trusted" as const }];
    invokeMock.mockResolvedValue(entries);
    await expect(listWorkspaceTrust()).resolves.toEqual(entries);
    expect(invokeMock).toHaveBeenCalledWith("list_workspace_trust");
  });

  it("does nothing outside Tauri", async () => {
    isTauriMock.mockReturnValue(false);
    await expect(getWorkspaceTrust("D:\\proj")).resolves.toBeNull();
    await setWorkspaceTrust("D:\\proj", true);
    await expect(listWorkspaceTrust()).resolves.toEqual([]);
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe("workspace trust switch flow", () => {
  it("prompts only when status is null and switches after trusting", async () => {
    mockTrustStatus(null);
    const store = makeStore();

    const pending = store.getState().setWorkspace("D:\\new");
    await tick();
    expect(store.getState().workspaceTrustPrompt).toEqual({ path: "D:\\new" });

    await store.getState().answerWorkspaceTrust("trusted");
    await pending;

    expect(invokeMock).toHaveBeenCalledWith("set_workspace_trust", {
      workspace: "D:\\new",
      trusted: true,
    });
    expect(store.getState().workspace).toBe("D:\\new");
    expect(store.getState().workspaceTrust).toBe("trusted");
    expect(store.getState().workspaceTrustPrompt).toBeNull();
  });

  it("does not switch when the prompt is cancelled", async () => {
    mockTrustStatus(null);
    const store = makeStore();

    const pending = store.getState().setWorkspace("D:\\cancel");
    await tick();
    await store.getState().answerWorkspaceTrust("cancelled");
    await pending;

    expect(store.getState().workspace).toBe("");
    expect(store.getState().workspaceTrustPrompt).toBeNull();
    expect(invokeMock).not.toHaveBeenCalledWith(
      "set_workspace_trust",
      expect.anything(),
    );
  });

  it.each(["trusted", "untrusted"] as const)(
    "does not prompt for a known %s workspace",
    async (status) => {
      mockTrustStatus(status);
      const store = makeStore();

      await store.getState().setWorkspace("D:\\known");

      expect(store.getState().workspaceTrustPrompt).toBeNull();
      expect(store.getState().workspaceTrust).toBe(status);
      expect(store.getState().workspace).toBe("D:\\known");
    },
  );

  it("does not prompt outside Tauri and still switches", async () => {
    isTauriMock.mockReturnValue(false);
    const store = makeStore();

    await store.getState().setWorkspace("D:\\browser");

    expect(store.getState().workspaceTrustPrompt).toBeNull();
    expect(store.getState().workspace).toBe("D:\\browser");
    expect(store.getState().workspaceTrust).toBe("unknown");
  });

  it("cancels an open prompt when another switch starts", async () => {
    mockTrustStatus(null);
    const store = makeStore();

    const first = store.getState().setWorkspace("D:\\one");
    await tick();
    expect(store.getState().workspaceTrustPrompt).toEqual({ path: "D:\\one" });

    const second = store.getState().setWorkspace("D:\\two");
    await tick();
    await first;
    expect(store.getState().workspace).toBe("");
    expect(store.getState().workspaceTrustPrompt).toEqual({ path: "D:\\two" });

    await store.getState().answerWorkspaceTrust("trusted");
    await second;

    expect(store.getState().workspace).toBe("D:\\two");
  });

  it("keeps the prompt open and reports a failed trust write for retry", async () => {
    let failOnce = true;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "workspace_trust_status") return null;
      if (command === "set_workspace_trust") {
        if (failOnce) {
          failOnce = false;
          throw new Error("disk full");
        }
        return undefined;
      }
      return undefined;
    });
    const store = makeStore();

    const pending = store.getState().setWorkspace("D:\\retry");
    await tick();
    expect(store.getState().workspaceTrustPrompt).toEqual({ path: "D:\\retry" });

    await store.getState().answerWorkspaceTrust("trusted");

    expect(store.getState().workspaceTrustPrompt).toEqual({ path: "D:\\retry" });
    expect(store.getState().workspaceTrustError).toContain("disk full");
    expect(store.getState().workspace).toBe("");

    await store.getState().answerWorkspaceTrust("trusted");
    await pending;

    expect(store.getState().workspaceTrustPrompt).toBeNull();
    expect(store.getState().workspaceTrustError).toBeNull();
    expect(store.getState().workspace).toBe("D:\\retry");
    expect(store.getState().workspaceTrust).toBe("trusted");
  });

  it("tracks when the trust status has been loaded", async () => {
    mockTrustStatus("trusted");
    const store = makeStore();
    expect(store.getState().workspaceTrustLoaded).toBe(false);

    await store.getState().refreshWorkspaceTrust("D:\\proj");

    expect(store.getState().workspaceTrustLoaded).toBe(true);
    expect(store.getState().workspaceTrust).toBe("trusted");
  });

  it("marks trust loaded without invoking outside Tauri", async () => {
    isTauriMock.mockReturnValue(false);
    const store = makeStore();

    await store.getState().refreshWorkspaceTrust("D:\\browser");

    expect(store.getState().workspaceTrustLoaded).toBe(true);
    expect(store.getState().workspaceTrust).toBe("unknown");
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
