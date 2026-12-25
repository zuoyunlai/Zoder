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

const { backendState } = vi.hoisted(() => ({
  backendState: {
    backendStatus: null as null | {
      generation: number;
      activeId: string;
      kind: string;
      state: "starting" | "ready" | "error";
    },
  },
}));
vi.mock("../../state/store", () => {
  const useAppStore = (selector: (state: typeof backendState) => unknown) =>
    selector(backendState);
  return { useAppStore };
});

import { ModelSettings } from "./ModelSettings";
import { saveBackendModels } from "../../backendModels";

const deepseek = {
  id: "zoder-deepseek",
  file: "deepseek.json",
  displayName: "DeepSeek",
  baseUrl: "https://api.deepseek.com/v1/chat/completions",
  apiKeyEnv: "DEEPSEEK_API_KEY",
  keyAccount: "deepseek",
  builtin: true,
  hasKey: true,
  models: [{ name: "deepseek-flash", context_limit: 1048576 }],
  timeoutSeconds: 600,
  maxRetries: 3,
  preservesThinking: true,
};

const openrouter = {
  id: "openrouter",
  file: "openrouter.json",
  displayName: "OpenRouter",
  baseUrl: "https://openrouter.ai/api/v1/chat/completions",
  apiKeyEnv: "OPENROUTER_API_KEY",
  keyAccount: "openrouter",
  builtin: false,
  hasKey: false,
  models: [{ name: "openai/gpt-4o", context_limit: 128000 }],
  timeoutSeconds: 600,
  maxRetries: 3,
  preservesThinking: true,
};

describe("ModelSettings", () => {
  beforeEach(() => {
    backendState.backendStatus = null;
    localStorage.clear();
    invoke.mockReset();
    invoke.mockImplementation((command: string) => {
      if (command === "list_model_providers") {
        return Promise.resolve([deepseek, openrouter]);
      }
      if (command === "backend_list") {
        return Promise.resolve({
          version: 1,
          activeId: "bundled",
          profiles: [
            {
              id: "bundled",
              name: "goose",
              transport: { kind: "bundled" },
              trustedHash: null,
              builtin: true,
              trusted: true,
              providerConfig: true,
            },
            {
              id: "claude",
              name: "Claude Code",
              transport: {
                kind: "stdio",
                command: "claude",
                args: [],
                cwd: "",
                envNames: [],
              },
              trustedHash: "confirmed",
              builtin: false,
              trusted: true,
              providerConfig: false,
            },
          ],
        });
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(cleanup);

  it("states which backends the model provider settings apply to", async () => {
    render(<ModelSettings />);

    expect(
      await screen.findByText("这里的模型供应商与 API 密钥只作用于 goose（内置）。"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        "当前活动后端的模型与凭据由该后端自行配置，不受下方设置影响。",
      ),
    ).toBeNull();
  });

  it("warns when the active backend configures its own providers", async () => {
    backendState.backendStatus = {
      generation: 1,
      activeId: "claude",
      kind: "stdio",
      state: "ready",
    };
    render(<ModelSettings />);

    expect(
      await screen.findByText(
        "当前活动后端的模型与凭据由该后端自行配置，不受下方设置影响。",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText("这里的模型供应商与 API 密钥只作用于 goose（内置）。"),
    ).toBeInTheDocument();
  });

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
    expect(screen.getByLabelText("GPT")).toHaveTextContent("G");
  });

  it("fills the context limit from bundled metadata when the model changes", async () => {
    render(<ModelSettings />);
    await screen.findByText("DeepSeek");
    fireEvent.click(
      screen.getByRole("button", { name: "编辑 OpenRouter" }),
    );

    fireEvent.change(screen.getByLabelText("模型名称 1"), {
      target: { value: "anthropic/claude-sonnet-5" },
    });

    expect(screen.getByLabelText("上下文上限 1")).toHaveValue("200000");
  });

  it("keeps a manually edited context limit", async () => {
    render(<ModelSettings />);
    await screen.findByText("DeepSeek");
    fireEvent.click(
      screen.getByRole("button", { name: "编辑 OpenRouter" }),
    );

    fireEvent.change(screen.getByLabelText("上下文上限 1"), {
      target: { value: "64000" },
    });
    fireEvent.change(screen.getByLabelText("模型名称 1"), {
      target: { value: "anthropic/claude-sonnet-5" },
    });

    expect(screen.getByLabelText("上下文上限 1")).toHaveValue("64000");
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
          models: [
            {
              name: "openai/gpt-4o",
              context_limit: 128000,
              original_name: "openai/gpt-4o",
              thinking_preservation_format: "",
            },
          ],
          originalFile: "openrouter.json",
          preservesThinking: true,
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
      file: "openrouter.json",
    });
    expect(
      screen.getByText("配置已更新；将在下次使用 goose（内置）时生效"),
    ).toBeInTheDocument();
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
          models: [
            {
              name: "m1",
              context_limit: null,
              original_name: null,
              thinking_preservation_format: "",
            },
          ],
          originalFile: null,
          preservesThinking: true,
          timeoutSeconds: 600,
          maxRetries: 3,
          initialRetryIntervalMs: 1000,
          maxRetryIntervalMs: 30000,
        },
      }),
    );
  });

  it("saves thinking preservation settings", async () => {
    render(<ModelSettings />);
    await screen.findByText("OpenRouter");
    fireEvent.click(
      screen.getByRole("button", { name: "编辑 OpenRouter" }),
    );

    fireEvent.change(
      screen.getByLabelText("思考回放格式 1"),
      { target: { value: "content_xml" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("save_model_provider", {
        provider: expect.objectContaining({
          preservesThinking: true,
          models: [
            expect.objectContaining({
              name: "openai/gpt-4o",
              thinking_preservation_format: "content_xml",
            }),
          ],
        }),
      }),
    );
  });

  it("retries the API key after the provider configuration was already saved", async () => {
    let keyAttempts = 0;
    invoke.mockImplementation((command: string) => {
      if (command === "list_model_providers") {
        return Promise.resolve([deepseek, openrouter]);
      }
      if (command === "save_model_provider") {
        return Promise.resolve(undefined);
      }
      if (command === "set_model_provider_key") {
        keyAttempts += 1;
        if (keyAttempts === 1) {
          return Promise.reject(new Error("credential store busy"));
        }
        return Promise.resolve(undefined);
      }
      return Promise.resolve(undefined);
    });
    render(<ModelSettings />);
    await screen.findByText("DeepSeek");
    fireEvent.click(screen.getByRole("button", { name: "添加模型供应商" }));
    fireEvent.change(screen.getByLabelText("供应商 ID"), {
      target: { value: "myprovider" },
    });
    fireEvent.change(screen.getByLabelText("显示名称"), {
      target: { value: "My Provider" },
    });
    fireEvent.change(screen.getByLabelText("API 密钥"), {
      target: { value: "sk-retry" },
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

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "credential store busy",
    );
    expect(
      screen.getByText("供应商配置已保存，可重试保存 API 密钥"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("供应商 ID")).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(
        screen.getByText("配置已更新；将在下次使用 goose（内置）时生效"),
      ).toBeInTheDocument(),
    );
    const saves = invoke.mock.calls.filter(
      ([command]) => command === "save_model_provider",
    );
    expect(saves).toHaveLength(2);
    expect(
      (saves[1]?.[1] as { provider: { originalFile: string } }).provider
        .originalFile,
    ).toBe("myprovider.json");
    const keys = invoke.mock.calls.filter(
      ([command]) => command === "set_model_provider_key",
    );
    expect(keys).toHaveLength(2);
    expect(keys[1]?.[1]).toEqual({
      id: "myprovider",
      key: "sk-retry",
      file: "myprovider.json",
    });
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
        file: "deepseek.json",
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
        file: "openrouter.json",
      }),
    );
    confirm.mockRestore();
  });

  it("fetches models and adds the selected ones with context limits", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "list_model_providers") {
        return Promise.resolve([deepseek, openrouter]);
      }
      if (command === "backend_list") {
        return Promise.resolve({
          version: 1,
          activeId: "bundled",
          profiles: [],
        });
      }
      if (command === "fetch_provider_models") {
        return Promise.resolve([
          { id: "openai/gpt-4o", contextLimit: 128000 },
          { id: "anthropic/claude-sonnet-5", contextLimit: null },
          { id: "my-local-model", contextLimit: 64000 },
        ]);
      }
      return Promise.resolve(undefined);
    });
    render(<ModelSettings />);
    await screen.findByText("OpenRouter");
    fireEvent.click(
      screen.getByRole("button", { name: "编辑 OpenRouter" }),
    );

    fireEvent.change(screen.getByLabelText("API 密钥"), {
      target: { value: "sk-or" },
    });
    fireEvent.click(screen.getByRole("button", { name: "拉取模型" }));

    const group = await screen.findByRole("group", { name: "可拉取的模型" });
    expect(group).toHaveTextContent("上下文 128000");
    expect(invoke).toHaveBeenCalledWith("fetch_provider_models", {
      baseUrl: "https://openrouter.ai/api/v1/chat/completions",
      key: "sk-or",
      providerId: "openrouter",
      file: "openrouter.json",
    });
    expect(
      screen.getByRole("checkbox", { name: "选择模型 openai/gpt-4o" }),
    ).toBeDisabled();
    expect(screen.getByText("已添加")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "选择模型 anthropic/claude-sonnet-5",
      }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "选择模型 my-local-model" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "添加所选" }));

    expect(screen.getByLabelText("模型名称 2")).toHaveValue(
      "anthropic/claude-sonnet-5",
    );
    expect(screen.getByLabelText("上下文上限 2")).toHaveValue("200000");
    expect(screen.getByLabelText("模型名称 3")).toHaveValue("my-local-model");
    expect(screen.getByLabelText("上下文上限 3")).toHaveValue("64000");
    expect(screen.getByLabelText("模型名称 1")).toHaveValue("openai/gpt-4o");
  });

  it("shows a fetch error without discarding the model catalog", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "list_model_providers") {
        return Promise.resolve([deepseek, openrouter]);
      }
      if (command === "backend_list") {
        return Promise.resolve({
          version: 1,
          activeId: "bundled",
          profiles: [],
        });
      }
      if (command === "fetch_provider_models") {
        return Promise.reject(new Error("拉取模型失败：HTTP 401"));
      }
      return Promise.resolve(undefined);
    });
    render(<ModelSettings />);
    await screen.findByText("OpenRouter");
    fireEvent.click(
      screen.getByRole("button", { name: "编辑 OpenRouter" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "拉取模型" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "拉取模型失败：HTTP 401",
    );
    expect(screen.getByLabelText("模型名称 1")).toHaveValue("openai/gpt-4o");
  });

  it("explains external backends and shows their last-known models", async () => {
    backendState.backendStatus = {
      generation: 1,
      activeId: "claude",
      kind: "stdio",
      state: "ready",
    };
    saveBackendModels("claude", [
      {
        id: "model",
        options: [
          { value: "claude-sonnet-5", name: "Sonnet 5" },
          { value: "claude-opus-5", name: "Opus 5" },
        ],
      },
    ]);
    invoke.mockImplementation((command: string) => {
      if (command === "list_model_providers") {
        return Promise.resolve([deepseek]);
      }
      if (command === "backend_list") {
        return Promise.resolve({
          version: 1,
          activeId: "claude",
          profiles: [
            {
              id: "bundled",
              name: "goose",
              transport: { kind: "bundled" },
              builtin: true,
              trusted: true,
              providerConfig: true,
            },
            {
              id: "claude",
              name: "Claude Code",
              transport: {
                kind: "stdio",
                command: "npx",
                args: ["-y", "@agentclientprotocol/claude-agent-acp@0.116.0"],
                cwd: "",
                envNames: [],
              },
              builtin: false,
              trusted: true,
              providerConfig: false,
              preset: "claude-code",
            },
            {
              id: "codex",
              name: "Codex",
              transport: {
                kind: "stdio",
                command: "npx",
                args: ["-y", "@agentclientprotocol/codex-acp@2.13.0"],
                cwd: "",
                envNames: [],
              },
              builtin: false,
              trusted: true,
              providerConfig: false,
              preset: "codex",
            },
          ],
        });
      }
      return Promise.resolve(undefined);
    });
    render(<ModelSettings />);

    const section = await screen.findByRole("region", {
      name: "其他后端",
    });
    expect(section).toHaveTextContent("其他后端（由各自 CLI 自行配置）");
    expect(section).toHaveTextContent("当前活动后端");
    expect(section).toHaveTextContent(
      "需要先登录 Claude CLI；订阅额度与 Agent SDK 计费不同，请按需选择。",
    );
    expect(section).toHaveTextContent("上次会话中该后端返回的模型：");
    expect(section).toHaveTextContent("Sonnet 5");
    expect(section).toHaveTextContent("Opus 5");
    expect(section).toHaveTextContent(
      "需要 Codex 登录；适配器会启动并固定自己的 codex app-server 版本。",
    );
    expect(section).toHaveTextContent(
      "尚未记录到模型列表；连接并在该后端建立会话后会自动显示。",
    );
  });
});
