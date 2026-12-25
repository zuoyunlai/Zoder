import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithShortcuts as render } from "../../test-utils";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import { FirstRunSetup } from "./FirstRunSetup";

const deepseek = {
  id: "zoder-deepseek",
  file: "deepseek.json",
  displayName: "DeepSeek",
  baseUrl: "https://api.deepseek.com/v1/chat/completions",
  apiKeyEnv: "DEEPSEEK_API_KEY",
  hasKey: false,
  models: [{ name: "deepseek-flash" }],
};

function mockCommands(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(async (command: string) => {
    if (command === "list_model_providers") return [deepseek];
    if (command === "fetch_provider_models") return [{ id: "deepseek-flash" }];
    if (command === "set_model_provider_key") return undefined;
    if (command === "pick_workspace_folder") return null;
    return overrides[command];
  });
}

describe("FirstRunSetup (differentiation-visibility FR-006)", () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockReset();
    mockCommands();
  });
  afterEach(cleanup);

  it("walks provider → model → workspace and is skippable", async () => {
    const onClose = vi.fn();
    const onOpenExample = vi.fn();
    render(
      <FirstRunSetup
        open
        onClose={onClose}
        onOpenExample={onOpenExample}
      />,
    );
    expect(
      screen.getByRole("dialog", { name: "首次使用配置" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("未保存密钥")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("API 密钥"), {
      target: { value: "sk-test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    expect(
      await screen.findByText("连接成功，返回 1 个模型"),
    ).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("fetch_provider_models", {
      baseUrl: deepseek.baseUrl,
      key: "sk-test",
      providerId: "zoder-deepseek",
      file: "deepseek.json",
    });

    fireEvent.click(screen.getByRole("button", { name: "保存并继续" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("set_model_provider_key", {
        id: "zoder-deepseek",
        key: "sk-test",
        file: "deepseek.json",
      }),
    );
    expect(await screen.findByRole("radio")).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "设为默认并继续" }));
    expect(
      await screen.findByRole("button", { name: "选择工作区并打开" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "打开示例工作区" }));
    expect(onOpenExample).toHaveBeenCalledTimes(1);
  });

  it("closes without configuring anything when set up later is chosen", async () => {
    const onClose = vi.fn();
    render(<FirstRunSetup open onClose={onClose} />);
    await screen.findByLabelText("选择模型供应商");
    fireEvent.click(screen.getByRole("button", { name: "稍后配置" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalledWith("set_model_provider_key", expect.anything());
  });

  it("closes on Escape", async () => {
    const onClose = vi.fn();
    render(<FirstRunSetup open onClose={onClose} />);
    await screen.findByLabelText("选择模型供应商");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
