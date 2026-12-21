import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: unknown) => undefined),
  listeners: new Map<string, Set<(event: unknown) => void>>(),
  holdListens: false,
  holdResolvers: [] as Array<() => void>,
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) =>
    mocks.invoke(...(args as [string, unknown?])),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string, handler: (event: unknown) => void) => {
    const handlers = mocks.listeners.get(event) ?? new Set();
    handlers.add(handler);
    mocks.listeners.set(event, handlers);
    if (mocks.holdListens) {
      await new Promise<void>((resolve) => {
        mocks.holdResolvers.push(resolve);
      });
    }
    return () => {
      handlers.delete(handler);
    };
  },
}));

vi.mock("../lsp", () => ({
  invalidateLspCache: vi.fn(async () => undefined),
  isDiagnosticsSource: () => true,
}));

import { useWorkspaceWatcher } from "./useWorkspaceWatcher";

function emitWorkspaceChanged(payload: string[]) {
  for (const handler of mocks.listeners.get("workspace-changed") ?? []) {
    handler({ payload });
  }
}

describe("useWorkspaceWatcher", () => {
  afterEach(() => {
    cleanup();
    mocks.invoke.mockClear();
    mocks.listeners.clear();
    mocks.holdListens = false;
    mocks.holdResolvers.length = 0;
  });

  it("unlistens when listen resolves after the hook unmounts", async () => {
    mocks.holdListens = true;
    const { unmount } = renderHook(() => useWorkspaceWatcher("C:/proj", true));
    await waitFor(() => expect(mocks.holdResolvers).toHaveLength(2));
    unmount();
    const resolvers = mocks.holdResolvers.splice(0);
    for (const resolve of resolvers) resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.listeners.get("workspace-changed")?.size ?? 0).toBe(0);
    mocks.holdListens = false;
  });

  it("batches files changed in the same debounce window into one update", async () => {
    renderHook(() => useWorkspaceWatcher("C:/proj", true));
    await waitFor(() =>
      expect(mocks.listeners.get("workspace-changed")?.size ?? 0).toBe(2),
    );

    emitWorkspaceChanged(["src/a.ts", "src/b.ts"]);

    const updates = () =>
      mocks.invoke.mock.calls.filter(([command]) => command === "update_workspace_file");
    await waitFor(() => expect(updates().length).toBeGreaterThan(0), {
      timeout: 1500,
    });
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(updates()).toEqual([
      [
        "update_workspace_file",
        {
          workspace: "C:/proj",
          relative: "src/a.ts",
          relatives: ["src/b.ts"],
        },
      ],
    ]);
  });
});
