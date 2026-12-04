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

describe("ModelSettings", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation((command: string) => {
      if (command === "list_provider_models") {
        return Promise.resolve([
          { name: "deepseek-chat", context_limit: 131072 },
        ]);
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(cleanup);

  it("edits and saves the provider model list", async () => {
    render(<ModelSettings />);

    expect(await screen.findByDisplayValue("deepseek-chat")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "添加模型" }));
    fireEvent.change(screen.getByLabelText("模型名称 2"), {
      target: { value: "deepseek-reasoner" },
    });
    fireEvent.change(screen.getByLabelText("上下文上限 2"), {
      target: { value: "65536" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存模型" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("save_provider_models", {
        provider: "deepseek",
        models: [
          { name: "deepseek-chat", context_limit: 131072 },
          { name: "deepseek-reasoner", context_limit: 65536 },
        ],
      }),
    );
    expect(screen.getByText("已保存，重启应用后生效")).toBeInTheDocument();
  });

  it("rejects an empty model name before saving", async () => {
    render(<ModelSettings />);
    await screen.findByDisplayValue("deepseek-chat");

    fireEvent.click(screen.getByRole("button", { name: "添加模型" }));
    fireEvent.click(screen.getByRole("button", { name: "保存模型" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "模型名称不能为空",
    );
    expect(invoke).not.toHaveBeenCalledWith(
      "save_provider_models",
      expect.anything(),
    );
  });
});
