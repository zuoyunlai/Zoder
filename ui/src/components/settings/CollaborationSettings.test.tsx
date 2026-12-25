import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderWithShortcuts as render } from "../../test-utils";

const { openStageMock, cancelMock } = vi.hoisted(() => ({
  openStageMock: vi.fn(async () => undefined),
  cancelMock: vi.fn(),
}));

vi.mock("../../state/store", () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      openCollaborationStage: openStageMock,
      cancelCollaboration: cancelMock,
    }),
}));

import { saveCollaborationRun } from "../../collaboration";
import { CollaborationSettings } from "./CollaborationSettings";

describe("CollaborationSettings (R4-1 FR-006)", () => {
  beforeEach(() => {
    localStorage.clear();
    openStageMock.mockReset();
    saveCollaborationRun({
      id: "run-1",
      templateName: "计划 → 执行 → 审查",
      createdAt: "2026-12-24T00:00:00.000Z",
      baseWorkspace: "C:\\work",
      isolation: "worktree",
      parentThreadId: "collab-run-1",
      stages: [
        {
          role: "plan",
          backendId: "bundled",
          status: "completed",
          startedAt: 1000,
          finishedAt: 2500,
          tokens: 123,
          sessionId: "s-plan",
          output: "plan output",
        },
        {
          role: "execute",
          backendId: "claude",
          status: "failed",
          startedAt: 3000,
          finishedAt: 4000,
          error: "boom",
        },
      ],
    });
  });
  afterEach(cleanup);

  it("lists runs with stage status, duration, tokens and opens a stage thread", () => {
    render(<CollaborationSettings />);
    expect(screen.getAllByText(/计划 → 执行 → 审查/).length).toBeGreaterThan(0);
    expect(screen.getByText("已完成")).toBeInTheDocument();
    expect(screen.getByText("失败")).toBeInTheDocument();
    expect(screen.getByText(/1\.5 s/)).toBeInTheDocument();
    expect(screen.getByText(/123 tokens/)).toBeInTheDocument();
    expect(screen.getByText("boom")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "打开线程" }));
    expect(openStageMock).toHaveBeenCalledWith("bundled", "s-plan");
  });

  it("opens the new collaboration dialog", () => {
    render(<CollaborationSettings />);
    fireEvent.click(screen.getByRole("button", { name: "新建协作" }));
    expect(
      screen.getByRole("dialog", { name: "协作模板" }),
    ).toBeInTheDocument();
  });
});
