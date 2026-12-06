import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ConnectionBanner } from "./ConnectionBanner";

describe("ConnectionBanner", () => {
  afterEach(cleanup);

  it("shows a reconnect action on error", () => {
    const onReconnect = vi.fn();
    render(
      <ConnectionBanner
        status="error"
        error="连接已断开，请重连"
        onReconnect={onReconnect}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("连接已断开");
    fireEvent.click(screen.getByRole("button", { name: "重连" }));
    expect(onReconnect).toHaveBeenCalled();
  });

  it("shows a non-connection error without the reconnect action", () => {
    render(
      <ConnectionBanner
        status="ready"
        error="切换 provider 失败"
        onReconnect={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("切换 provider 失败");
    expect(
      screen.queryByRole("button", { name: "重连" }),
    ).not.toBeInTheDocument();
  });

  it("copies the error message", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <ConnectionBanner
        status="ready"
        error="切换 provider 失败"
        onReconnect={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "复制" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("切换 provider 失败"),
    );
    expect(
      screen.getByRole("button", { name: "已复制" }),
    ).toBeInTheDocument();
  });

  it("shows a connecting hint", () => {
    render(
      <ConnectionBanner status="connecting" error={null} onReconnect={() => {}} />,
    );

    expect(screen.getByText("正在连接…")).toBeInTheDocument();
  });

  it("renders nothing when ready", () => {
    render(
      <ConnectionBanner status="ready" error={null} onReconnect={() => {}} />,
    );

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("正在连接…")).not.toBeInTheDocument();
  });
});
