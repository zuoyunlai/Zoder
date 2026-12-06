import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invoke(...args),
}));

import { PairingSettings } from "./PairingSettings";

describe("PairingSettings", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation((command: string) => {
      if (command === "pairing_status") return Promise.resolve(null);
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

  it("shows an empty state without clients", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "pairing_status") return Promise.resolve(null);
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
});
