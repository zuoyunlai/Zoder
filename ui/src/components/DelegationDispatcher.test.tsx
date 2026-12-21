import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { DelegationDispatcher } from "./DelegationDispatcher";
import { useAppStore } from "../state/store";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => true),
}));

let originalWakes: ReturnType<
  typeof useAppStore.getState
>["deliverDelegationWakes"];
let originalDispatches: ReturnType<
  typeof useAppStore.getState
>["deliverDelegationDispatches"];

beforeEach(() => {
  const state = useAppStore.getState();
  originalWakes = state.deliverDelegationWakes;
  originalDispatches = state.deliverDelegationDispatches;
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(invoke).mockReset();
});

afterEach(() => {
  cleanup();
  useAppStore.setState({
    deliverDelegationWakes: originalWakes,
    deliverDelegationDispatches: originalDispatches,
    delegationAsks: [],
    delegationGates: [],
    delegatedSessions: {},
  });
  vi.clearAllMocks();
});

describe("DelegationDispatcher", () => {
  it("delivers wakes and dispatches without any open thread or dock", async () => {
    const wakes = vi.fn(async (..._args: unknown[]) => {});
    const dispatches = vi.fn(async (..._args: unknown[]) => {});
    useAppStore.setState({
      deliverDelegationWakes: wakes,
      deliverDelegationDispatches: dispatches,
    });
    const threads = [
      {
        threadId: "p1",
        backendId: "alpha",
        acpSessionId: "parent-session",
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
        backendId: "beta",
        acpSessionId: "child-session",
        workspace: "C:\\work",
        workspaceScope: "local",
        hostId: "beta",
        title: "Child",
        relation: "delegated",
        parentThreadId: "p1",
        createdAt: "1",
        updatedAt: "1",
      },
    ];
    const tasks = [
      {
        taskId: "t1",
        parentThreadId: "p1",
        status: "dispatched",
        spec: "do work",
        currentDispatchId: "d1",
      },
    ];
    const dispatchesList = [
      {
        dispatchId: "d1",
        taskId: "t1",
        backendId: "beta",
        threadId: "c1",
        attempt: 1,
        deliveryState: "pending",
      },
    ];
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === "thread_list") return { version: 1, threads };
      if (command === "orchestration_list") {
        return {
          tasks,
          dispatches: dispatchesList,
          messages: [
            { messageId: "ask-1", kind: "ask", body: "question" },
            {
              messageId: "w1",
              parentThreadId: "p1",
              kind: "wake",
              body: "done",
              deliveryState: "pending",
            },
            {
              messageId: "m1",
              parentThreadId: "p1",
              kind: "thread_send",
              body: "hello",
              deliveryState: "pending",
            },
            {
              messageId: "i1",
              parentThreadId: "p1",
              kind: "thread_interrupt",
              body: "stop",
              deliveryState: "pending",
            },
          ],
          gates: [],
        };
      }
      return undefined;
    });

    render(<DelegationDispatcher />);

    await waitFor(() => expect(wakes).toHaveBeenCalledTimes(1));
    expect(
      (wakes.mock.calls[0][0] as Array<{ messageId: string }>).map(
        (message) => message.messageId,
      ),
    ).toEqual(["w1", "m1", "i1"]);
    expect(wakes.mock.calls[0][1]).toMatchObject([
      { threadId: "p1", acpSessionId: "parent-session" },
      { threadId: "c1", acpSessionId: "child-session" },
    ]);
    expect(dispatches).toHaveBeenCalledWith(tasks, dispatchesList, threads);
    expect(useAppStore.getState().delegatedSessions).toEqual({
      "beta:child-session": "Child",
    });
    expect(useAppStore.getState().delegationAsks).toEqual([
      {
        messageId: "ask-1",
        taskId: undefined,
        dispatchId: undefined,
        threadId: undefined,
        body: "question",
        answer: undefined,
        answeredBy: undefined,
      },
    ]);
  });

  it("does nothing outside Tauri", async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    render(<DelegationDispatcher />);
    await Promise.resolve();
    expect(invoke).not.toHaveBeenCalled();
  });
});
