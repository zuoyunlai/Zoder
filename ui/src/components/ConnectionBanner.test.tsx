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

  // ---- T011: SSH error type tests -----------------------------------------

  it("renders auth_failed error with localized message", () => {
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="auth_failed"
        onReconnect={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("认证失败");
  });

  it("renders timeout error with localized message", () => {
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="timeout"
        onReconnect={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("连接超时");
  });

  it("renders unreachable error with localized message", () => {
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="unreachable"
        onReconnect={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("主机不可达");
  });

  it("renders unknown error with errorDetails when available", () => {
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="unknown"
        errorDetails="Some unexpected SSH error"
        onReconnect={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Some unexpected SSH error",
    );
  });

  it("falls back to generic error when errorType is unknown without details", () => {
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="unknown"
        onReconnect={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("未知错误");
  });

  it("copies errorDetails when available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <ConnectionBanner
        status="error"
        error="generic"
        errorType="auth_failed"
        errorDetails="Permission denied (publickey)"
        onReconnect={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "复制" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("Permission denied (publickey)"),
    );
  });
});
