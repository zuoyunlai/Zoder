import { describe, expect, it } from "vitest";
import type { AcpConnection } from "../acp/connection";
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
});
