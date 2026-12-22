import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
  isTauriMock: vi.fn(() => true),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

import { AgentSettings } from "./AgentSettings";
import engineSchema from "../../settings/engine.json";

const settings = {
  maxTurns: "10",
  autoCompactThreshold: "0.8",
  autoCompactTokenLimit: "100000",
  contextLimit: "128000",
  autoEffortEnabled: "true",
  toolPairSummarization: "true",
  toolCallCutoff: "3",
  retryTimeout: "60",
  failureTimeout: "30",
  stopHookBlockCap: "5",
};

describe("AgentSettings", () => {
  beforeEach(() => {
    isTauriMock.mockReturnValue(true);
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "read_engine_settings") return settings;
      if (command === "has_typesafe_key") return false;
      return undefined;
    });
  });

  afterEach(() => {
    cleanup();
    isTauriMock.mockReset();
  });

  it("shows a desktop-only notice outside the desktop runtime", async () => {
    isTauriMock.mockReturnValue(false);

    render(<AgentSettings />);

    expect(
      await screen.findByText("浏览器模式无法编辑引擎设置，请在桌面端操作。"),
    ).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("resets every setting to its default after confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<AgentSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "恢复默认设置" }),
    );

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("save_engine_setting", {
        key: "GOOSE_MAX_TURNS",
        value: "",
      }),
    );
    expect(invokeMock).toHaveBeenCalledWith("save_engine_setting", {
      key: "GOOSE_AUTO_EFFORT_ENABLED",
      value: "",
    });
    expect(invokeMock).toHaveBeenCalledWith("save_engine_setting", {
      key: "GOOSE_STOP_HOOK_BLOCK_CAP",
      value: "",
    });
    expect(
      await screen.findByText("已恢复默认设置，重启应用后生效"),
    ).toBeInTheDocument();
    expect(screen.getByPlaceholderText("1000")).toHaveValue("");

    confirm.mockRestore();
  });

  it("clears the saved TypeSafe key", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "read_engine_settings") return settings;
      if (command === "has_typesafe_key") return true;
      return undefined;
    });
    render(<AgentSettings />);

    expect(await screen.findByText("已保存密钥")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "清除密钥" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("set_typesafe_key", {
        key: "",
      }),
    );
    expect(screen.queryByText("已保存密钥")).not.toBeInTheDocument();
  });

  it("keeps settings when the confirmation is declined", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<AgentSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "恢复默认设置" }),
    );

    expect(confirm).toHaveBeenCalled();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(2));
    expect(
      invokeMock.mock.calls.some(
        ([command]) => command === "save_engine_setting",
      ),
    ).toBe(false);

    confirm.mockRestore();
  });

  it("renders every setting from the shared schema", async () => {
    render(<AgentSettings />);
    await screen.findByRole("button", { name: "恢复默认设置" });

    for (const def of engineSchema.settings) {
      expect(screen.getAllByText(def.label).length).toBeGreaterThan(0);
    }
  });

  it("saves schema values and clears a disabled dependent", async () => {
    render(<AgentSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("save_engine_setting", {
        key: "GOOSE_MAX_TURNS",
        value: "10",
      }),
    );
    expect(invokeMock).toHaveBeenCalledWith("save_engine_setting", {
      key: "GOOSE_AUTO_COMPACT_THRESHOLD",
      value: "0.8",
    });
    expect(invokeMock).toHaveBeenCalledWith("save_engine_setting", {
      key: "TYPESAFE_API_STYLE",
      value: "typesafe",
    });
  });

  it("does not show the obsolete external backend placeholder", async () => {
    render(<AgentSettings />);
    await screen.findByRole("button", { name: "恢复默认设置" });

    expect(screen.queryByText("外部后端（ACP）")).not.toBeInTheDocument();
    expect(screen.queryByText("使用外部后端")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "使用外部后端" })).not.toBeInTheDocument();
  });

  it("clears the tool cutoff when tool-pair compression is off", async () => {
    render(<AgentSettings />);
    const toggle = await screen.findByRole("checkbox", {
      name: "工具对压缩",
    });
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("save_engine_setting", {
        key: "GOOSE_TOOL_CALL_CUTOFF",
        value: "",
      }),
    );
  });
});
