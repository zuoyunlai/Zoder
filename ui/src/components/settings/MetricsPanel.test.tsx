import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  getLocalMetrics,
  recordApproval,
  recordSessionCreated,
  recordTurnCompleted,
  resetMetricsForTests,
} from "../../metrics";
import { MetricsPanel } from "./MetricsPanel";

describe("MetricsPanel", () => {
  beforeEach(() => {
    localStorage.clear();
    resetMetricsForTests();
    recordTurnCompleted({
      backendId: "bundled",
      totalTokens: 1234,
      costUsd: 0.05,
      costKnown: true,
    });
    recordSessionCreated();
    recordApproval(true);
    recordApproval(false);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows local metric counts and clears them after confirmation", () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<MetricsPanel />);

    expect(screen.getByRole("heading", { name: "本地指标" })).toBeInTheDocument();
    expect(screen.getByText("bundled")).toBeInTheDocument();
    expect(screen.getByText("1 / 1")).toBeInTheDocument();
    expect(screen.getByText(/1,234/)).toBeInTheDocument();
    expect(screen.getByText(/0\.05/)).toBeInTheDocument();
    expect(screen.getByText(/不包含密钥、消息正文或文件内容/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "清除本地指标" }));
    expect(getLocalMetrics().turnsCompleted).toBe(0);
    expect(getLocalMetrics().approvalsAllowed).toBe(0);
  });

  it("keeps metrics when clearing is cancelled", () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<MetricsPanel />);
    fireEvent.click(screen.getByRole("button", { name: "清除本地指标" }));
    expect(getLocalMetrics().turnsCompleted).toBe(1);
  });
});
