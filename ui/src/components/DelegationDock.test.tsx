import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { DelegationDock } from "./DelegationDock";
import { useAppStore } from "../state/store";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => true),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useAppStore.setState({ delegationAsks: [], delegationGates: [], delegatedSessions: {} });
});

describe("DelegationDock (P3 T043)", () => {
  it("loads delegated threads, orchestration asks/gates and mirrors child sessions", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockResolvedValue({
      tasks: [{ taskId: "t1", parentThreadId: "p1", status: "dispatched" }],
      dispatches: [
        {
          dispatchId: "d1",
          taskId: "t1",
          backendId: "codex",
          threadId: "c1",
          attempt: 1,
        },
      ],
      messages: [
        {
          messageId: "m1",
          dispatchId: "d1",
          taskId: "t1",
          kind: "ask",
          body: "Which branch?",
        },
      ],
      gates: [{ gateId: "g1", taskId: "t1", question: "Ship it?", options: ["yes", "no"] }],
    });
    const store = useAppStore.getState();
    useAppStore.setState({
      delegatedSessions: {},
      delegationAsks: [],
      delegationGates: [],
    });
    const { listThreads } = await import("../threads");
    void listThreads;
    // listThreads uses the same mocked invoke: return a threads file for the
    // second parallel call.
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === "thread_list") {
        return {
          version: 1,
          threads: [
            {
              threadId: "p1",
              backendId: "claude",
              workspace: "C:\\work",
              workspaceScope: "local",
              hostId: "local",
              title: "Parent",
              relation: "main",
              createdAt: "1",
              updatedAt: "1",
            },
            {
              threadId: "c1",
              backendId: "codex",
              acpSessionId: "child-session",
              workspace: "C:\\work",
              workspaceScope: "local",
              hostId: "local",
              title: "Child worker",
              relation: "delegated",
              parentThreadId: "p1",
              createdAt: "1",
              updatedAt: "1",
            },
          ],
        };
      }
      return {
        tasks: [{ taskId: "t1", parentThreadId: "p1", status: "dispatched" }],
        dispatches: [
          { dispatchId: "d1", taskId: "t1", backendId: "codex", threadId: "c1", attempt: 1 },
        ],
        messages: [
          {
            messageId: "m1",
            dispatchId: "d1",
            taskId: "t1",
            kind: "ask",
            body: "Which branch?",
          },
        ],
        gates: [{ gateId: "g1", taskId: "t1", question: "Ship it?", options: ["yes", "no"] }],
      };
    });
    render(<DelegationDock rootThreadId="p1" />);
    expect(await screen.findByText("Child worker")).toBeInTheDocument();
    expect(screen.getByText("来自子线程：Child worker")).toBeInTheDocument();
    expect(screen.getByText("Ship it?")).toBeInTheDocument();
    await waitFor(() =>
      expect(useAppStore.getState().delegatedSessions["codex:child-session"]).toBe("Child worker"),
    );
    expect(store).toBeTruthy();
  });
});
