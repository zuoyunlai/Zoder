import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
  isTauriMock: vi.fn(() => true),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

import {
  getDefaultMode,
  getGuardrailsEnabled,
  getModelStatusLineEnabled,
  getPromptLanguage,
  getReplyStyle,
  getSessionBudgetUsd,
  getShowThinking,
  getSpellCheckEnabled,
  getToolCallTitlesEnabled,
  getTurnBudgetUsd,
  setDefaultMode,
  setDictationProvider,
  setGuardrailsEnabled,
  setModelStatusLineEnabled,
  setPromptLanguage,
  setReplyStyle,
  setSessionBudgetUsd,
  setShowThinking,
  setSpellCheckEnabled,
  setToolCallTitlesEnabled,
  setTurnBudgetUsd,
} from "../../preferences";
import { ChatSettings } from "./ChatSettings";
import { useAppStore } from "../../state/store";

describe("ChatSettings", () => {
  it("does not read voice settings outside the desktop runtime", async () => {
    isTauriMock.mockReturnValue(false);

    render(<ChatSettings />);

    expect(
      await screen.findByText("语音输入设置仅在桌面端可用"),
    ).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("read_voice_settings");
  });

  beforeEach(() => {
    isTauriMock.mockReturnValue(true);
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "read_voice_settings") {
        return {
          baseUrl: "https://api.siliconflow.cn/v1",
          model: "FunAudioLLM/SenseVoiceSmall",
          hasKey: true,
        };
      }
      return undefined;
    });
    setDictationProvider("siliconflow");
    setDefaultMode("auto");
    setReplyStyle("detailed");
    setShowThinking(true);
    setSpellCheckEnabled(false);
    setGuardrailsEnabled(true);
    setSessionBudgetUsd(null);
    setTurnBudgetUsd(null);
    setModelStatusLineEnabled(false);
    setToolCallTitlesEnabled(true);
    setPromptLanguage("off");
  });

  afterEach(() => {
    cleanup();
    isTauriMock.mockReset();
    setDictationProvider("siliconflow");
    setDefaultMode("smart_approve");
    setReplyStyle("compact");
    setShowThinking(false);
    setSpellCheckEnabled(true);
    setGuardrailsEnabled(true);
    setSessionBudgetUsd(null);
    setTurnBudgetUsd(null);
    setModelStatusLineEnabled(false);
    setToolCallTitlesEnabled(true);
    setPromptLanguage("off");
    useAppStore.setState({ backendInfo: null, backendStatus: null });
  });

  it("toggles the model-visible status line", () => {
    render(<ChatSettings />);

    const toggle = screen.getByRole("checkbox", {
      name: "发送时附加状态行",
    });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);

    expect(toggle).toBeChecked();
    expect(getModelStatusLineEnabled()).toBe(true);
  });

  it("toggles model-generated tool call titles", () => {
    render(<ChatSettings />);

    const toggle = screen.getByRole("checkbox", {
      name: "为工具调用生成可读标题",
    });
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);

    expect(toggle).not.toBeChecked();
    expect(getToolCallTitlesEnabled()).toBe(false);
  });

  it("sets the thinking language when the backend advertises support", async () => {
    useAppStore.setState({
      backendInfo: {
        protocolVersion: 1,
        agentInfo: { name: "goose", version: "1.62.0" },
        agentCapabilities: { _meta: { goose: {} } } as never,
        authMethods: [],
      },
      backendStatus: {
        generation: 1,
        activeId: "test",
        kind: "stdio",
        state: "ready",
      } as never,
    });
    render(<ChatSettings />);

    const select = screen.getByRole("combobox", {
      name: "思考与回复语言",
    });
    expect(select).not.toBeDisabled();

    fireEvent.change(select, { target: { value: "zh" } });

    await waitFor(() => expect(getPromptLanguage()).toBe("zh"));
  });

  it("disables the thinking language when the backend does not support it", () => {
    render(<ChatSettings />);

    expect(
      screen.getByRole("combobox", { name: "思考与回复语言" }),
    ).toBeDisabled();
  });

  it("resets chat preferences after confirmation", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<ChatSettings />);

    fireEvent.click(screen.getByRole("button", { name: "恢复默认设置" }));

    expect(confirm).toHaveBeenCalled();
    expect(getDefaultMode()).toBe("smart_approve");
    expect(getReplyStyle()).toBe("compact");
    expect(getShowThinking()).toBe(false);
    expect(getSpellCheckEnabled()).toBe(true);
    confirm.mockRestore();
  });

  it("notes that the default mode only applies to the built-in goose backend", () => {
    render(<ChatSettings />);

    expect(
      screen.getByText(
        "该默认模式仅作用于 goose（内置）；外部 CLI 使用其自身的权限模式。",
      ),
    ).toBeInTheDocument();
  });

  it("keeps preferences when the confirmation is declined", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<ChatSettings />);

    fireEvent.click(screen.getByRole("button", { name: "恢复默认设置" }));

    expect(confirm).toHaveBeenCalled();
    expect(getDefaultMode()).toBe("auto");
    expect(getReplyStyle()).toBe("detailed");
    expect(getShowThinking()).toBe(true);
    expect(getSpellCheckEnabled()).toBe(false);
    confirm.mockRestore();
  });

  it("updates guardrail budgets and the enable switch", () => {
    render(<ChatSettings />);

    fireEvent.change(screen.getByLabelText("会话预算（USD）"), {
      target: { value: "5" },
    });
    expect(getSessionBudgetUsd()).toBe(5);

    fireEvent.change(screen.getByLabelText("单轮预算（USD）"), {
      target: { value: "0.5" },
    });
    expect(getTurnBudgetUsd()).toBe(0.5);

    fireEvent.click(screen.getByRole("checkbox", { name: "启用护栏" }));
    expect(getGuardrailsEnabled()).toBe(false);
  });

  it("switches voice input between SiliconFlow and the chat model", async () => {
    render(<ChatSettings />);

    const select = screen.getByLabelText("语音输入提供商");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("read_voice_settings"),
    );

    fireEvent.change(select, { target: { value: "model" } });

    expect(
      screen.getByText("使用当前聊天模型转写，模型需支持音频输入。"),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("接口地址")).not.toBeInTheDocument();

    fireEvent.change(select, { target: { value: "siliconflow" } });

    expect(screen.getByLabelText("接口地址")).toHaveValue(
      "https://api.siliconflow.cn/v1",
    );
    expect(invokeMock).toHaveBeenCalledWith("save_voice_settings", {
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "FunAudioLLM/SenseVoiceSmall",
    });
  });

  it("saves and clears the speech recognition key", async () => {
    render(<ChatSettings />);

    const keyInput = await screen.findByLabelText("语音识别 API Key");
    fireEvent.change(keyInput, { target: { value: "sk-test" } });
    fireEvent.click(screen.getByRole("button", { name: "保存密钥" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("set_voice_key", {
        key: "sk-test",
      }),
    );

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "清除密钥" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("clear_voice_key"),
    );
    confirm.mockRestore();
  });

  it("saves a custom ASR endpoint", async () => {
    render(<ChatSettings />);

    const select = screen.getByLabelText("语音输入提供商");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("read_voice_settings"),
    );
    fireEvent.change(select, { target: { value: "custom" } });

    fireEvent.change(screen.getByLabelText("接口地址"), {
      target: { value: "https://asr.example.com/v1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("save_voice_settings", {
        baseUrl: "https://asr.example.com/v1",
        model: "FunAudioLLM/SenseVoiceSmall",
      }),
    );
  });
});
