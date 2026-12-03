import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
