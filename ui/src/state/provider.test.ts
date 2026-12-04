import { beforeEach, describe, expect, it } from "vitest";
import type {
  PromptResponse,
  SessionNotification,
} from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import { saveLastModel, saveLastProvider } from "../providers";
import { createAppStore } from "./store";

const PROVIDER_OPTIONS = [
  { value: "rustcode-deepseek", name: "DeepSeek" },
  { value: "rustcode-glm", name: "GLM" },
];

function optionsFor(provider: string, model?: string) {
  const isGlm = provider === "rustcode-glm";
  const models = isGlm
    ? ["glm-4.5", "glm-4-plus"]
    : ["deepseek-chat", "deepseek-reasoner"];
  return [
    {
      id: "provider",
      name: "Provider",
      type: "select",
      currentValue: provider,
      options: PROVIDER_OPTIONS,
    },
    {
      id: "model",
      name: "Model",
      type: "select",
      currentValue: model ?? models[0],
      options: models.map((value) => ({ value, name: value })),
    },
  ];
}

class ProviderConnection implements AcpConnection {
  calls: Array<[string, string, string]> = [];
  private updateHandler = (_notification: SessionNotification) => {};
  private provider = "rustcode-deepseek";
  private model?: string;

  async initialize() {
    return { protocolVersion: 1 };
  }
  async listSessions() {
    return {
      sessions: [
        {
          sessionId: "s2",
          cwd: "C:\\",
          title: "Two",
          _meta: { providerId: "rustcode-glm", modelId: "glm-4-plus" },
        },
      ],
    } as never;
  }
  async newSession() {
    return {
      sessionId: "s1",
      configOptions: optionsFor("rustcode-deepseek"),
    } as never;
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
  async setConfigOption(sessionId: string, configId: string, value: string) {
    this.calls.push([sessionId, configId, value]);
    if (configId === "provider") {
      this.provider = value;
      this.model = undefined;
    }
    if (configId === "model") this.model = value;
    return {
      configOptions: optionsFor(this.provider, this.model),
    } as never;
  }
  onSessionUpdate(handler: (notification: SessionNotification) => void) {
    this.updateHandler = handler;
  }
  onPermissionRequest() {}
  onClosed() {}
  close() {}

  emit(update: unknown) {
    this.updateHandler({ sessionId: "s1", update } as never);
  }
}

function makeStore(connection: ProviderConnection) {
  return createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\",
  });
}

describe("provider switching", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("switches provider and applies the returned config options", async () => {
    const connection = new ProviderConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().newSession();

    await store.getState().setProvider("rustcode-glm");

    expect(connection.calls).toContainEqual([
      "s1",
      "provider",
      "rustcode-glm",
    ]);
    const options = store.getState().configOptions as Array<{
      id: string;
      currentValue?: string;
      options?: Array<{ value: string }>;
    }>;
    expect(
      options.find((option) => option.id === "provider")?.currentValue,
    ).toBe("rustcode-glm");
    expect(options.find((option) => option.id === "model")?.currentValue).toBe(
      "glm-4.5",
    );
  });

  it("applies config_option_update notifications", async () => {
    const connection = new ProviderConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().newSession();

    connection.emit({
      sessionUpdate: "config_option_update",
      configOptions: optionsFor("rustcode-glm"),
    });

    const options = store.getState().configOptions as Array<{
      id: string;
      currentValue?: string;
    }>;
    expect(
      options.find((option) => option.id === "provider")?.currentValue,
    ).toBe("rustcode-glm");
    expect(options.find((option) => option.id === "model")?.currentValue).toBe(
      "glm-4.5",
    );
  });

  it("reapplies the last provider when creating a new session", async () => {
    const connection = new ProviderConnection();
    const store = makeStore(connection);
    await store.getState().init();
    saveLastProvider("rustcode-glm");

    await store.getState().newSession();

    expect(connection.calls).toContainEqual([
      "s1",
      "provider",
      "rustcode-glm",
    ]);
    const options = store.getState().configOptions as Array<{
      id: string;
      currentValue?: string;
    }>;
    expect(
      options.find((option) => option.id === "provider")?.currentValue,
    ).toBe("rustcode-glm");
  });

  it("restores the saved model when switching providers", async () => {
    const connection = new ProviderConnection();
    const store = makeStore(connection);
    await store.getState().init();
    await store.getState().newSession();
    saveLastModel("rustcode-glm", "glm-4-plus");

    await store.getState().setProvider("rustcode-glm");

    expect(connection.calls).toContainEqual(["s1", "model", "glm-4-plus"]);
    const options = store.getState().configOptions as Array<{
      id: string;
      currentValue?: string;
    }>;
    expect(options.find((option) => option.id === "model")?.currentValue).toBe(
      "glm-4-plus",
    );
  });

  it("restores the saved model for the current provider on a new session", async () => {
    const connection = new ProviderConnection();
    const store = makeStore(connection);
    await store.getState().init();
    saveLastModel("rustcode-deepseek", "deepseek-reasoner");

    await store.getState().newSession();

    expect(connection.calls).toContainEqual([
      "s1",
      "model",
      "deepseek-reasoner",
    ]);
  });

  it("applies config options when loading an existing session", async () => {
    const connection = new ProviderConnection();
    const store = makeStore(connection);
    await store.getState().init();

    await store.getState().openSession("s2");

    expect(connection.calls).toContainEqual([
      "s2",
      "provider",
      "rustcode-glm",
    ]);
    expect(connection.calls).toContainEqual(["s2", "model", "glm-4-plus"]);

    const options = store.getState().configOptions as Array<{
      id: string;
      currentValue?: string;
    }>;
    expect(
      options.find((option) => option.id === "provider")?.currentValue,
    ).toBe("rustcode-glm");
    expect(options.find((option) => option.id === "model")?.currentValue).toBe(
      "glm-4-plus",
    );
  });
});
