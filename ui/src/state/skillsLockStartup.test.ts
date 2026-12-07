import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AcpConnection } from "../acp/connection";
import { createAppStore } from "./store";

const { loadMock, compareMock } = vi.hoisted(() => ({
  loadMock: vi.fn(),
  compareMock: vi.fn(),
}));

vi.mock("../skillsLock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../skillsLock")>();
  return {
    ...actual,
    loadSkillsLock: loadMock,
    compareSkillsLock: compareMock,
  };
});

class SkillConnection implements AcpConnection {
  listSkills = vi.fn(async () => [
    {
      type: "skill",
      name: "conventions",
      description: "",
      content: "x",
      path: "C:\\work\\.agents\\skills\\conventions",
      global: false,
      writable: true,
    },
  ]);

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return { sessions: [] } as never;
  }
  async newSession() {
    return { sessionId: "s1", modes: {}, configOptions: [] } as never;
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
  close() {}
}

function makeStore(connection = new SkillConnection()) {
  return createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\work",
  });
}

async function waitForNotice(store: ReturnType<typeof makeStore>) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const notice = store.getState().notice;
    if (notice) return notice;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return store.getState().notice;
}

describe("skills lock startup check", () => {
  beforeEach(() => {
    localStorage.clear();
    loadMock.mockReset();
    compareMock.mockReset();
  });

  it("warns when the project lock has drifted", async () => {
    loadMock.mockResolvedValue({ version: 1, skills: { conventions: { hash: "x" } } });
    compareMock.mockResolvedValue([
      { name: "conventions", state: "changed" },
    ]);
    const store = makeStore();

    await store.getState().init();

    expect(await waitForNotice(store)).toContain("技能锁有 1 处变更");
  });

  it("stays quiet when there is no lock", async () => {
    loadMock.mockResolvedValue(null);
    const store = makeStore();

    await store.getState().init();

    expect(store.getState().notice).toBeNull();
    expect(compareMock).not.toHaveBeenCalled();
  });
});
