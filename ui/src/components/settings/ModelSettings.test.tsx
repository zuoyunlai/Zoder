import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invoke(...args),
}));

import { ModelSettings } from "./ModelSettings";

const deepseek = {
  id: "zoder-deepseek",
  displayName: "DeepSeek",
  baseUrl: "https://api.deepseek.com/v1/chat/completions",
  apiKeyEnv: "DEEPSEEK_API_KEY",
  keyAccount: "deepseek",
  builtin: true,
  hasKey: true,
  models: [{ name: "deepseek-chat", context_limit: 131072 }],
  timeoutSeconds: 600,
  maxRetries: 3,
};

const openrouter = {
  id: "openrouter",
  displayName: "OpenRouter",
  baseUrl: "https://openrouter.ai/api/v1/chat/completions",
  apiKeyEnv: "OPENROUTER_API_KEY",
  keyAccount: "openrouter",
  builtin: false,
  hasKey: false,
  models: [{ name: "openai/gpt-4o", context_limit: 128000 }],
  timeoutSeconds: 600,
  maxRetries: 3,
};

describe("ModelSettings", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation((command: string) => {
      if (command === "list_model_providers") {
        return Promise.resolve([deepseek, openrouter]);
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(cleanup);

  it("lists providers and opens the editor", async () => {
    render(<ModelSettings />);

    expect(await screen.findByText("DeepSeek")).toBeInTheDocument();
    expect(screen.getByText("OpenRouter")).toBeInTheDocument();
    expect(screen.getByText("自定义")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "编辑 OpenRouter" }),
    );

    expect(screen.getByLabelText("供应商 ID")).toHaveValue("openrouter");
    expect(screen.getByLabelText("供应商 ID")).toBeDisabled();
    expect(screen.getByLabelText("显示名称")).toHaveValue("OpenRouter");
    expect(screen.getByLabelText("API 地址")).toHaveValue(
      "https://openrouter.ai/api/v1/chat/completions",
    );
    expect(screen.getByLabelText("环境变量名")).toHaveValue(
      "OPENROUTER_API_KEY",
    );
    expect(screen.getByLabelText("模型名称 1")).toHaveValue("openai/gpt-4o");
  });

  it("saves provider settings and the API key", async () => {
    render(<ModelSettings />);
    await screen.findByText("OpenRouter");
    fireEvent.click(
      screen.getByRole("button", { name: "编辑 OpenRouter" }),
    );

    fireEvent.change(screen.getByLabelText("API 地址"), {
      target: { value: "https://proxy.example.com/v1/chat/completions" },
    });
    fireEvent.change(screen.getByLabelText("API 密钥"), {
      target: { value: "sk-or" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("save_model_provider", {
        provider: {
          id: "openrouter",
          displayName: "OpenRouter",
          baseUrl: "https://proxy.example.com/v1/chat/completions",
          apiKeyEnv: "OPENROUTER_API_KEY",
          models: [{ name: "openai/gpt-4o", context_limit: 128000 }],
          timeoutSeconds: 600,
          maxRetries: 3,
          initialRetryIntervalMs: null,
          maxRetryIntervalMs: null,
        },
      }),
    );
    expect(invoke).toHaveBeenCalledWith("set_model_provider_key", {
      id: "openrouter",
      key: "sk-or",
    });
    expect(screen.getByText("已保存，重启应用后生效")).toBeInTheDocument();
  });

  it("adds a custom provider", async () => {
    render(<ModelSettings />);
    await screen.findByText("DeepSeek");
    fireEvent.click(screen.getByRole("button", { name: "添加模型供应商" }));

    fireEvent.change(screen.getByLabelText("供应商 ID"), {
      target: { value: "myprovider" },
    });
    fireEvent.change(screen.getByLabelText("显示名称"), {
      target: { value: "My Provider" },
    });
    fireEvent.change(screen.getByLabelText("API 地址"), {
      target: { value: "https://x.example/v1/chat/completions" },
    });
    fireEvent.change(screen.getByLabelText("环境变量名"), {
      target: { value: "MY_PROVIDER_KEY" },
    });
    fireEvent.change(screen.getByLabelText("模型名称 1"), {
      target: { value: "m1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("save_model_provider", {
        provider: {
          id: "myprovider",
          displayName: "My Provider",
          baseUrl: "https://x.example/v1/chat/completions",
          apiKeyEnv: "MY_PROVIDER_KEY",
          models: [{ name: "m1", context_limit: null }],
          timeoutSeconds: 600,
          maxRetries: 3,
          initialRetryIntervalMs: 1000,
          maxRetryIntervalMs: 30000,
        },
      }),
    );
  });

  it("clears a configured provider key", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<ModelSettings />);
    await screen.findByText("DeepSeek");
    fireEvent.click(screen.getByRole("button", { name: "编辑 DeepSeek" }));
    fireEvent.click(screen.getByRole("button", { name: "清除密钥" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("clear_model_provider_key", {
        id: "zoder-deepseek",
      }),
    );
    confirm.mockRestore();
  });

  it("deletes a custom provider after confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<ModelSettings />);
    await screen.findByText("OpenRouter");

    fireEvent.click(
      screen.getByRole("button", { name: "删除 OpenRouter" }),
    );

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("delete_model_provider", {
        id: "openrouter",
      }),
    );
    confirm.mockRestore();
  });
});
