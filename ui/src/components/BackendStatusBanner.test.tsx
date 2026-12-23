import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BackendStatusBanner } from "./BackendStatusBanner";
import type { BackendStatus } from "../state/store";
import { setLanguage } from "../i18n";

const externalError: BackendStatus = {
  generation: 2,
  activeId: "prod",
  kind: "stdio",
  state: "error",
  reason: "握手失败",
};

describe("BackendStatusBanner", () => {
  afterEach(cleanup);

  it("renders nothing without a runtime status", () => {
    render(
      <BackendStatusBanner
        status={null}
        onRetry={() => {}}
        onSwitchToBundled={() => {}}
      />,
    );

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders nothing while the backend is ready", () => {
    render(
      <BackendStatusBanner
        status={{ ...externalError, state: "ready", reason: undefined }}
        onRetry={() => {}}
        onSwitchToBundled={() => {}}
      />,
    );

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders nothing while an external backend is starting", () => {
    render(
      <BackendStatusBanner
        status={{ ...externalError, state: "starting", reason: undefined }}
        onRetry={() => {}}
        onSwitchToBundled={() => {}}
      />,
    );

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("leaves bundled errors to the connection banner", () => {
    render(
      <BackendStatusBanner
        status={{ ...externalError, activeId: "bundled", kind: "bundled" }}
        onRetry={() => {}}
        onSwitchToBundled={() => {}}
      />,
    );

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the reason and both actions for an external error", () => {
    render(
      <BackendStatusBanner
        status={externalError}
        onRetry={() => {}}
        onSwitchToBundled={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("外部后端不可用");
    expect(screen.getByRole("alert")).toHaveTextContent("握手失败");
    expect(
      screen.getByRole("button", { name: "重试后端" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "切换到内置 goose" }),
    ).toBeInTheDocument();
  });

  it("omits the reason when the backend reports none", () => {
    render(
      <BackendStatusBanner
        status={{ ...externalError, reason: undefined }}
        onRetry={() => {}}
        onSwitchToBundled={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("外部后端不可用");
    expect(screen.getByRole("alert")).not.toHaveTextContent("握手失败");
  });

  it("calls the retry and restore handlers", () => {
    const onRetry = vi.fn();
    const onSwitchToBundled = vi.fn();
    render(
      <BackendStatusBanner
        status={externalError}
        onRetry={onRetry}
        onSwitchToBundled={onSwitchToBundled}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "重试后端" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onSwitchToBundled).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "切换到内置 goose" }));
    expect(onSwitchToBundled).toHaveBeenCalledTimes(1);
  });

  // R4c: the banner has to render English copy when the app runs in English.
  // The EN entry is load-bearing: without it the alert keeps the Chinese
  // sentence and the assertion below fails.
  it("renders the English copy when the language is English", () => {
    setLanguage("en");
    try {
      render(
        <BackendStatusBanner
          status={externalError}
          onRetry={() => {}}
          onSwitchToBundled={() => {}}
        />,
      );

      expect(screen.getByRole("alert")).toHaveTextContent(
        "External backend unavailable",
      );
      expect(
        screen.getByRole("button", { name: "Retry backend" }),
      ).toBeInTheDocument();
    } finally {
      setLanguage("zh");
    }
  });
});
