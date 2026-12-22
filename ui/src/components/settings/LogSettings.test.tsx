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
  isTauri: isTauriMock,
  invoke: invokeMock,
}));

import { LogSettings } from "./LogSettings";

describe("LogSettings", () => {
  beforeEach(() => {
    isTauriMock.mockReturnValue(true);
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string, args?: unknown) => {
      if (command === "list_logs") {
        return Promise.resolve([
          { name: "zoder-12.log", size: 2048, day: 12 },
          { name: "zoder-10.log", size: 512, day: 10 },
        ]);
      }
      if (command === "read_log") {
        const name = (args as { name: string }).name;
        return Promise.resolve(`content of ${name}`);
      }
      if (command === "clear_logs") {
        return Promise.resolve(2);
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    cleanup();
    isTauriMock.mockReset();
  });

  it("shows a desktop-only notice outside the desktop runtime", async () => {
    isTauriMock.mockReturnValue(false);

    render(<LogSettings />);

    expect(
      await screen.findByText("诊断日志仅在桌面端可用"),
    ).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("lists logs and previews the newest", async () => {
    render(<LogSettings />);

    expect(await screen.findByText("zoder-12.log")).toBeInTheDocument();
    expect(screen.getByText("zoder-10.log")).toBeInTheDocument();
    expect(
      await screen.findByText("content of zoder-12.log"),
    ).toBeInTheDocument();
  });

  it("switches files and clears logs", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<LogSettings />);
    await screen.findByText("zoder-12.log");

    fireEvent.click(screen.getByRole("button", { name: "zoder-10.log" }));

    expect(
      await screen.findByText("content of zoder-10.log"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "清空日志" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("clear_logs"),
    );
    expect(await screen.findByText("已清空 2 个日志文件")).toBeInTheDocument();
  });
});
