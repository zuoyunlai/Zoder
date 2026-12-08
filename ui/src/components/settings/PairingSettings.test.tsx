import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invoke(...args),
}));

import { PairingSettings, localControlPrefs } from "./PairingSettings";
import { setFeatureEnabled } from "../../features";
import { resetPlatformCapabilities } from "../../platform/policy";

describe("PairingSettings", () => {
  beforeEach(() => {
    resetPlatformCapabilities();
    setFeatureEnabled("LocalControl", true);
    localControlPrefs.set({ readOnly: false, groups: [] });
    invoke.mockReset();
    invoke.mockImplementation((command: string, args?: unknown) => {
      if (command === "pairing_status") return Promise.resolve(null);
      if (command === "local_control_status") {
        return Promise.resolve({
          running: false,
          port: null,
          readOnly: false,
          groups: [],
        });
      }
      if (command === "start_local_control") {
        return Promise.resolve({
          running: true,
          port: 4321,
          readOnly: Boolean(
            (args as { readOnly?: boolean } | undefined)?.readOnly,
          ),
          groups: (args as { groups?: string[] } | undefined)?.groups ?? [],
        });
      }
      if (command === "stop_local_control") {
        return Promise.resolve({
          running: false,
          port: null,
          readOnly: false,
          groups: [],
        });
      }
      if (command === "start_pairing") {
        return Promise.resolve("http://192.168.0.5:51789/?acp=ws://x&token=t");
      }
      if (command === "pairing_clients") {
        return Promise.resolve([
          {
            id: 7,
            label: "Pixel 9",
            createdAt: 1_800_000_000,
            connections: 1,
          },
        ]);
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(cleanup);

  it("lists connected clients and revokes one", async () => {
    render(<PairingSettings />);

    fireEvent.click(screen.getByRole("button", { name: "开始局域网配对" }));

    expect(await screen.findByText("Pixel 9")).toBeInTheDocument();
    expect(screen.getByText(/1 个连接/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "断开 Pixel 9" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("revoke_pairing_client", { id: 7 }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Pixel 9")).not.toBeInTheDocument(),
    );
  });

  it("copies the pairing link", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(<PairingSettings />);

    fireEvent.click(screen.getByRole("button", { name: "开始局域网配对" }));
    await screen.findByLabelText("浏览器配对链接");
    fireEvent.click(screen.getByRole("button", { name: "复制" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        "http://192.168.0.5:51789/?acp=ws://x&token=t",
      ),
    );
  });

  it("hides local control when its flag is off", () => {
    setFeatureEnabled("LocalControl", false);
    render(<PairingSettings />);

    expect(
      screen.queryByRole("button", { name: "启动本地控制" }),
    ).not.toBeInTheDocument();
    setFeatureEnabled("LocalControl", true);
  });

  it("starts a read-only pairing link", async () => {
    render(<PairingSettings />);

    fireEvent.click(screen.getByRole("button", { name: "开始只读配对" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("start_pairing", {
        readOnly: true,
      }),
    );
    expect(await screen.findByText(/只读链接/)).toBeInTheDocument();
  });

  it("starts and stops local control", async () => {
    render(<PairingSettings />);

    fireEvent.click(screen.getByRole("button", { name: "启动本地控制" }));

    expect(await screen.findByText("端口 4321")).toBeInTheDocument();
    expect(
      screen.getByText("本地控制已启动，端口 4321"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "停止本地控制" }));

    expect(await screen.findByText("本地控制已停止")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "启动本地控制" }),
    ).toBeInTheDocument();
  });

  it("starts local control in read-only mode", async () => {
    render(<PairingSettings />);

    fireEvent.click(await screen.findByRole("checkbox", { name: "只读模式" }));
    fireEvent.click(screen.getByRole("button", { name: "启动本地控制" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("start_local_control", {
        readOnly: true,
        groups: [],
      }),
    );
    expect(await screen.findByText("只读模式已启用")).toBeInTheDocument();
  });

  it("shows and locks the mode while local control is running", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "pairing_status") return Promise.resolve(null);
      if (command === "local_control_status") {
        return Promise.resolve({
          running: true,
          port: 4321,
          readOnly: true,
          groups: [],
        });
      }
      if (command === "pairing_clients") return Promise.resolve([]);
      return Promise.resolve(undefined);
    });

    render(<PairingSettings />);

    await screen.findByRole("button", { name: "停止本地控制" });
    const checkbox = screen.getByRole("checkbox", { name: "只读模式" });
    expect(checkbox).toBeChecked();
    expect(checkbox).toBeDisabled();
    expect(screen.getByText("只读模式已启用")).toBeInTheDocument();
  });

  it("starts local control with only the enabled groups", async () => {
    render(<PairingSettings />);

    fireEvent.click(await screen.findByRole("checkbox", { name: "提示词" }));
    fireEvent.click(screen.getByRole("button", { name: "启动本地控制" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("start_local_control", {
        readOnly: false,
        groups: ["sessions", "permissions", "schedules"],
      }),
    );
  });

  it("locks groups and shows the active subset while running", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "pairing_status") return Promise.resolve(null);
      if (command === "local_control_status") {
        return Promise.resolve({
          running: true,
          port: 4321,
          readOnly: false,
          groups: ["sessions"],
        });
      }
      if (command === "pairing_clients") return Promise.resolve([]);
      return Promise.resolve(undefined);
    });

    render(<PairingSettings />);

    const sessions = await screen.findByRole("checkbox", { name: "会话" });
    expect(sessions).toBeChecked();
    expect(sessions).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "提示词" })).not.toBeChecked();
    expect(screen.getByText("仅启用：会话")).toBeInTheDocument();
  });

  it("shows an empty state without clients", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "pairing_status") return Promise.resolve(null);
      if (command === "local_control_status") {
        return Promise.resolve({ running: false, port: null });
      }
      if (command === "start_pairing") return Promise.resolve("http://x/?token=t");
      if (command === "pairing_clients") return Promise.resolve([]);
      return Promise.resolve(undefined);
    });

    render(<PairingSettings />);
    fireEvent.click(screen.getByRole("button", { name: "开始局域网配对" }));

    expect(
      await screen.findByText(/还没有设备连接/),
    ).toBeInTheDocument();
  });

  it("keeps the pairing link when stopping fails", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "pairing_status") return Promise.resolve(null);
      if (command === "local_control_status") {
        return Promise.resolve({ running: false, port: null });
      }
      if (command === "start_pairing") {
        return Promise.resolve("http://192.168.0.5:51789/?token=t");
      }
      if (command === "pairing_clients") return Promise.resolve([]);
      if (command === "stop_pairing") {
        return Promise.reject(new Error("port busy"));
      }
      return Promise.resolve(undefined);
    });

    render(<PairingSettings />);
    fireEvent.click(screen.getByRole("button", { name: "开始局域网配对" }));
    await screen.findByLabelText("浏览器配对链接");

    fireEvent.click(screen.getByRole("button", { name: "停止配对" }));

    expect(await screen.findByText("port busy")).toBeInTheDocument();
    expect(
      (screen.getByLabelText("浏览器配对链接") as HTMLInputElement).value,
    ).toContain("192.168.0.5");
  });
});
