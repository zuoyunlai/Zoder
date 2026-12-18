import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactElement } from "react";
import type { DirEntry } from "../workspace";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: unknown) => undefined),
  listeners: new Map<string, (event: unknown) => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => mocks.invoke(...(args as [string, unknown?])),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string, handler: (event: unknown) => void) => {
    mocks.listeners.set(event, handler);
    return () => {
      mocks.listeners.delete(event);
    };
  },
}));

import { WorkspaceTree } from "./WorkspaceTree";

/** The tree contributes a `dialog` entry through `useShortcutScope`, which needs a provider. */
function renderTree(ui: ReactElement) {
  return render(<ShortcutProvider commands={[]}>{ui}</ShortcutProvider>);
}

describe("WorkspaceTree watcher", () => {
  afterEach(() => {
    cleanup();
    mocks.invoke.mockClear();
    mocks.listeners.clear();
  });

  it("watches the workspace and refreshes when a change event arrives", async () => {
    let entries: DirEntry[] = [
      { name: "src", path: "src", isDir: true },
    ];
    const listDir = vi.fn(async () => ({ entries, truncated: false }));

    renderTree(
      <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
    );

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("watch_workspace", {
        workspace: "C:/proj",
      }),
    );
    expect(await screen.findByText("src")).toBeInTheDocument();
    expect(listDir).toHaveBeenCalledTimes(1);

    entries = [...entries, { name: "new.txt", path: "new.txt", isDir: false }];
    mocks.listeners.get("workspace-changed")?.({});

    expect(await screen.findByText("new.txt")).toBeInTheDocument();
    await waitFor(() => expect(listDir).toHaveBeenCalledTimes(2));
  });

  it("refreshes only the changed file's parent when paths arrive", async () => {
    const listDir = vi.fn(async (path: string) => {
      if (path === "") return { entries: [{ name: "src", path: "src", isDir: true }], truncated: false };
      if (path === "src") {
        return { entries: [{ name: "main.ts", path: "src/main.ts", isDir: false }], truncated: false };
      }
      return { entries: [], truncated: false };
    });

    renderTree(
      <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
    );

    expect(await screen.findByText("src")).toBeInTheDocument();
    fireEvent.click(screen.getByText("src"));
    expect(await screen.findByText("main.ts")).toBeInTheDocument();

    const rootCalls = () =>
      listDir.mock.calls.filter(([path]) => path === "").length;
    expect(rootCalls()).toBe(1);
    const before = listDir.mock.calls.length;

    mocks.listeners.get("workspace-changed")?.({
      payload: ["src/main.ts"],
    });
    await waitFor(() => expect(listDir).toHaveBeenCalledTimes(before + 1));
    expect(listDir).toHaveBeenLastCalledWith("src");
    expect(rootCalls()).toBe(1);

    mocks.listeners.get("workspace-changed")?.({
      payload: ["vendor/x.ts"],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listDir).toHaveBeenCalledTimes(before + 1);
  });

  it("does not also poll on a timer when the watcher is active", async () => {
    const delays: number[] = [];
    const setIntervalSpy = vi
      .spyOn(window, "setInterval")
      .mockImplementation(((handler: TimerHandler, delay?: number) => {
        if (typeof delay === "number") delays.push(delay);
        return window.setTimeout(handler as () => void, delay);
      }) as unknown as typeof window.setInterval);
    try {
      const listDir = vi.fn(async () => ({ entries: [], truncated: false }));
      renderTree(
        <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
      );
      await waitFor(() =>
        expect(mocks.invoke).toHaveBeenCalledWith("watch_workspace", {
          workspace: "C:/proj",
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(delays).not.toContain(5000);
    } finally {
      setIntervalSpy.mockRestore();
    }
  });

  it("falls back to polling when the watcher cannot start", async () => {
    const delays: number[] = [];
    const setIntervalSpy = vi
      .spyOn(window, "setInterval")
      .mockImplementation(((handler: TimerHandler, delay?: number) => {
        if (typeof delay === "number") delays.push(delay);
        return window.setTimeout(handler as () => void, delay);
      }) as unknown as typeof window.setInterval);
    try {
      mocks.invoke.mockImplementationOnce(async () => {
        throw new Error("watcher unavailable");
      });
      const listDir = vi.fn(async () => ({ entries: [], truncated: false }));
      renderTree(
        <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
      );
      await waitFor(() => expect(delays).toContain(5000));
    } finally {
      setIntervalSpy.mockRestore();
    }
  });

  it("stops watching when the tree unmounts", async () => {
    const listDir = vi.fn(async () => ({ entries: [], truncated: false }));
    const view = renderTree(
      <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
    );

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("watch_workspace", {
        workspace: "C:/proj",
      }),
    );
    view.unmount();

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("unwatch_workspace"),
    );
    expect(mocks.listeners.has("workspace-changed")).toBe(false);
  });
});
