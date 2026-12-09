import { afterEach, describe, expect, it, vi } from "vitest";
import type { AcpConnection } from "../acp/connection";
import { setDictationProvider } from "../preferences";
import { createAppStore } from "./store";

type DictationConfig = {
  providers: Record<string, { configured: boolean; description: string }>;
};

class DictationConnection implements AcpConnection {
  dictationConfig = vi.fn<() => Promise<DictationConfig>>(async () => ({
    providers: { model: { configured: true, description: "chat model" } },
  }));
  transcribeDictation = vi.fn(async () => "你好");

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

async function readyStore(connection = new DictationConnection()) {
  const store = createAppStore(async () => connection, {
    acpUrl: "ws://127.0.0.1:1/acp",
    token: "token",
    cwd: "C:\\",
  });
  await store.getState().init();
  return { store, connection };
}

describe("dictation state", () => {
  afterEach(() => {
    setDictationProvider("siliconflow");
  });

  it("reports when the chat model can transcribe audio", async () => {
    setDictationProvider("model");
    const { store } = await readyStore();

    await expect(store.getState().dictationAvailability()).resolves.toEqual({
      ready: true,
      message: "",
    });
  });

  it("explains when the chat model cannot take audio", async () => {
    setDictationProvider("model");
    const connection = new DictationConnection();
    connection.dictationConfig.mockResolvedValue({
      providers: { model: { configured: false, description: "" } },
    });
    const { store } = await readyStore(connection);

    const availability = await store.getState().dictationAvailability();

    expect(availability.ready).toBe(false);
    expect(availability.message).toMatch(/音频/);
  });

  it("transcribes with the active chat model", async () => {
    setDictationProvider("model");
    const { store, connection } = await readyStore();

    const text = await store
      .getState()
      .transcribeAudio("YXVkaW8=", "audio/webm");

    expect(
      connection.transcribeDictation,
    ).toHaveBeenCalledWith("YXVkaW8=", "audio/webm", "model");
    expect(text).toBe("你好");
  });

  it("uses the OpenAI-compatible provider for the SiliconFlow preset", async () => {
    setDictationProvider("siliconflow");
    const connection = new DictationConnection();
    connection.dictationConfig.mockResolvedValue({
      providers: { openai: { configured: true, description: "" } },
    });
    const { store } = await readyStore(connection);

    await expect(store.getState().dictationAvailability()).resolves.toEqual({
      ready: true,
      message: "",
    });

    await store.getState().transcribeAudio("YXVkaW8=", "audio/webm");

    expect(
      connection.transcribeDictation,
    ).toHaveBeenCalledWith("YXVkaW8=", "audio/webm", "openai");
  });

  it("asks for an API key when the ASR provider is not configured", async () => {
    setDictationProvider("siliconflow");
    const connection = new DictationConnection();
    connection.dictationConfig.mockResolvedValue({
      providers: { openai: { configured: false, description: "" } },
    });
    const { store } = await readyStore(connection);

    const availability = await store.getState().dictationAvailability();

    expect(availability.ready).toBe(false);
    expect(availability.message).toMatch(/API Key/);
  });
});
