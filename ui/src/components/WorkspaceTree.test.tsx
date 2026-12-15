import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactElement } from "react";
import type { DirEntry, DirListing } from "../workspace";
import { REMOTE_UNAVAILABLE_TEXT, setLanguage } from "../i18n";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";
import { useAppStore } from "../state/store";
import { WorkspaceTree } from "./WorkspaceTree";

const tree: Record<string, DirEntry[]> = {
  "": [
    { name: "src", path: "src", isDir: true },
    { name: "README.md", path: "README.md", isDir: false },
  ],
  src: [{ name: "main.rs", path: "src/main.rs", isDir: false }],
};

function listing(entries: DirEntry[], truncated = false): DirListing {
  return { entries, truncated };
}

function makeLoader() {
  return vi.fn(async (relative: string) => listing(tree[relative] ?? []));
}

/** The tree contributes a `dialog` entry through `useShortcutScope`, which needs a provider. */
function renderTree(ui: ReactElement) {
  return render(<ShortcutProvider commands={[]}>{ui}</ShortcutProvider>);
}

describe("WorkspaceTree", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(cleanup);

  it("loads the root and expands directories lazily without refetching", async () => {
    const listDir = makeLoader();
    renderTree(
      <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
    );

    expect(await screen.findByText("README.md")).toBeInTheDocument();
    expect(listDir).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText("src"));
    expect(await screen.findByText("main.rs")).toBeInTheDocument();
    expect(listDir).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByText("src"));
    expect(screen.queryByText("main.rs")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("src"));
    expect(await screen.findByText("main.rs")).toBeInTheDocument();
    expect(listDir).toHaveBeenCalledTimes(2);
  });

  it("restores expanded directories from storage", async () => {
    window.localStorage.setItem(
      "zoder.treeExpanded",
      JSON.stringify({ "C:/proj": ["src"] }),
    );
    const listDir = makeLoader();
    renderTree(
      <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
    );

    expect(await screen.findByText("main.rs")).toBeInTheDocument();
    expect(listDir).toHaveBeenCalledWith("src");
  });

  it("collapses every expanded directory from the toolbar", async () => {
    renderTree(
      <WorkspaceTree root="C:/proj" listDir={makeLoader()} onOpenFile={() => {}} />,
    );
    fireEvent.click(await screen.findByText("src"));
    await screen.findByText("main.rs");

    fireEvent.click(screen.getByRole("button", { name: "折叠" }));

    expect(screen.queryByText("main.rs")).not.toBeInTheDocument();
    expect(
      JSON.parse(window.localStorage.getItem("zoder.treeExpanded") ?? "{}").value[
        "C:/proj"
      ],
    ).toEqual([]);
  });

  it("refreshes the root and expanded directories on demand", async () => {
    const listDir = makeLoader();
    renderTree(
      <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
    );

    fireEvent.click(await screen.findByText("src"));
    await screen.findByText("main.rs");
    expect(listDir).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "刷新文件树" }));

    await waitFor(() => expect(listDir).toHaveBeenCalledTimes(4));
  });

  it("opens a file through the callback", async () => {
    const onOpenFile = vi.fn();
    renderTree(
      <WorkspaceTree
        root="C:/proj"
        listDir={makeLoader()}
        onOpenFile={onOpenFile}
      />,
    );

    fireEvent.click(await screen.findByText("README.md"));
    expect(onOpenFile).toHaveBeenCalledWith("README.md");
  });

  it("drops entries that arrive after the workspace changed", async () => {
    let releaseOld: (value: DirListing) => void = () => {};
    const oldListing = new Promise<DirListing>((resolve) => {
      releaseOld = resolve;
    });
    const oldListDir = vi.fn((relative: string) =>
      relative === "" ? oldListing : Promise.resolve(listing([])),
    );
    const newListDir = vi.fn(async () =>
      listing([{ name: "new.txt", path: "new.txt", isDir: false }]),
    );

    const { rerender } = renderTree(
      <WorkspaceTree root="C:/old" listDir={oldListDir} onOpenFile={() => {}} />,
    );
    rerender(
      <ShortcutProvider commands={[]}>
        <WorkspaceTree root="C:/new" listDir={newListDir} onOpenFile={() => {}} />
      </ShortcutProvider>,
    );
    expect(await screen.findByText("new.txt")).toBeInTheDocument();

    releaseOld(listing([{ name: "old.txt", path: "old.txt", isDir: false }]));
    await waitFor(() =>
      expect(screen.queryByText("old.txt")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("new.txt")).toBeInTheDocument();
  });

  it("shows an error with a retry action", async () => {
    let failed = false;
    const listDir = vi.fn(async (relative: string) => {
      if (relative === "src" && !failed) {
        failed = true;
        throw new Error("boom");
      }
      return listing(tree[relative] ?? []);
    });

    renderTree(
      <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
    );

    fireEvent.click(await screen.findByText("src"));
    const retry = await screen.findByText("加载失败，重试");
    fireEvent.click(retry);

    expect(await screen.findByText("main.rs")).toBeInTheDocument();
  });

  it("shows the backend's refusal text next to the retry control", async () => {
    const refusal = "路径超出了允许的范围";
    const listDir = vi.fn(async () => {
      throw new Error(refusal);
    });

    renderTree(
      <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(refusal);
    expect(screen.getByText("加载失败，重试")).toBeInTheDocument();
  });

  it("reports a truncated root listing instead of pretending it is complete", async () => {
    const listDir = vi.fn(async () =>
      listing([{ name: "a.txt", path: "a.txt", isDir: false }], true),
    );

    renderTree(
      <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
    );

    expect(await screen.findByText("a.txt")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "条目过多，此目录仅显示部分结果",
    );
  });

  it("does not mention truncation when the listing is complete", async () => {
    const listDir = makeLoader();

    renderTree(
      <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
    );

    expect(await screen.findByText("README.md")).toBeInTheDocument();
    expect(
      screen.queryByText("条目过多，此目录仅显示部分结果"),
    ).not.toBeInTheDocument();
  });

  it("reports a truncated expanded directory", async () => {
    const listDir = vi.fn(async (relative: string) =>
      relative === "src"
        ? listing([{ name: "main.rs", path: "src/main.rs", isDir: false }], true)
        : listing(tree[relative] ?? []),
    );

    renderTree(
      <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
    );

    fireEvent.click(await screen.findByText("src"));
    expect(await screen.findByText("main.rs")).toBeInTheDocument();
    expect(
      await screen.findByText("条目过多，此目录仅显示部分结果"),
    ).toBeInTheDocument();
  });

  it("disables mutation buttons and shows reason in remote scope", async () => {
    useAppStore.setState({ workspaceScope: "remote" });
    try {
      renderTree(
        <WorkspaceTree root="/srv/proj" listDir={makeLoader()} onOpenFile={() => {}} />,
      );

      // The browse-only notice replaced the old blanket "此功能不可用" paragraph, but
      // the per-button reason is still the same shared string.
      const newFile = screen.getByRole("button", { name: "新建文件" });
      const newFolder = screen.getByRole("button", { name: "新建文件夹" });
      expect(newFile).toBeDisabled();
      expect(newFolder).toBeDisabled();
      expect(newFile).toHaveAttribute(
        "title",
        REMOTE_UNAVAILABLE_TEXT,
      );
    } finally {
      useAppStore.setState({ workspaceScope: "local" });
    }
  });

  it("still lists entries in remote scope and says only writes are blocked", async () => {
    useAppStore.setState({ workspaceScope: "remote" });
    try {
      const listDir = vi.fn(async () =>
        listing([
          {
            name: "README.md",
            path: "/srv/proj/README.md",
            isDir: false,
          },
        ]),
      );
      renderTree(
        <WorkspaceTree root="/srv/proj" listDir={listDir} onOpenFile={() => {}} />,
      );

      // Browsing works in remote scope now, so the panel must not claim otherwise.
      expect(await screen.findByText("README.md")).toBeInTheDocument();
      expect(
        screen.getByText("远程目录为只读浏览，新建、重命名与删除不可用"),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(REMOTE_UNAVAILABLE_TEXT),
      ).not.toBeInTheDocument();
    } finally {
      useAppStore.setState({ workspaceScope: "local" });
    }
  });

  it("does not persist expanded remote paths", async () => {
    useAppStore.setState({ workspaceScope: "remote" });
    try {
      const listDir = vi.fn(async (relative: string) =>
        relative === ""
          ? listing([{ name: "src", path: "/srv/proj/src", isDir: true }])
          : listing([]),
      );
      renderTree(
        <WorkspaceTree root="/srv/proj" listDir={listDir} onOpenFile={() => {}} />,
      );

      fireEvent.click(await screen.findByText("src"));
      await waitFor(() => expect(listDir).toHaveBeenCalledWith("/srv/proj/src"));

      // Nothing is written at all in remote scope, so the key may be absent;
      // asserting "no remote path landed" is the property, not the shape.
      const stored = window.localStorage.getItem("zoder.treeExpanded");
      const persisted = stored ? (JSON.parse(stored).value ?? {}) : {};
      expect(persisted).toEqual({});
    } finally {
      useAppStore.setState({ workspaceScope: "local" });
    }
  });

  it("polls on a timer locally but never for a remote tree", async () => {
    const original = window.setInterval.bind(window);
    const delays: number[] = [];
    const spy = vi
      .spyOn(window, "setInterval")
      .mockImplementation(((handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
        if (typeof delay === "number") delays.push(delay);
        return original(handler, delay, ...(rest as []));
      }) as unknown as typeof window.setInterval);

    const view = renderTree(
      <WorkspaceTree root="C:/proj" listDir={makeLoader()} onOpenFile={() => {}} />,
    );
    await screen.findByText("README.md");
    expect(delays).toContain(5000);
    view.unmount();

    delays.length = 0;
    useAppStore.setState({ workspaceScope: "remote" });
    try {
      renderTree(
        <WorkspaceTree root="/srv/proj" listDir={makeLoader()} onOpenFile={() => {}} />,
      );
      await screen.findByText("README.md");
      expect(delays).not.toContain(5000);
    } finally {
      useAppStore.setState({ workspaceScope: "local" });
      spy.mockRestore();
    }
  });

  it("keeps a remote refusal when the listing rejects while still remote", async () => {
    // "still remote" has to mean the browse gate is actually open: scope alone is
    // not enough, an SSH backend rests in "remote" with no live session. This case
    // opens the gate at request and leaves it open through the rejection, so the
    // discard branch is skipped because the live re-check still finds the gate open —
    // not because `requestedRemote` was false — and the refusal renders. What it pins
    // is that refusal-render branch plus the read-only hint and the retry entry in the
    // same render; the mirror case below overlaps it on store shape and refusal string.
    // A gate closed *at request* (`requestedRemote` false) is not exercised here.
    useAppStore.setState({
      workspaceScope: "remote",
      remoteState: "connected",
      remoteProfileId: "p1",
    });
    try {
      const refusal = "路径超出了允许的范围";
      const listDir = vi.fn(async () => {
        throw new Error(refusal);
      });
      renderTree(
        <WorkspaceTree root="/srv/proj" listDir={listDir} onOpenFile={() => {}} />,
      );

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(refusal);
      expect(screen.getByText("加载失败，重试")).toBeInTheDocument();
      expect(
        screen.getByText("远程目录为只读浏览，新建、重命名与删除不可用"),
      ).toBeInTheDocument();
    } finally {
      useAppStore.setState({
        workspaceScope: "local",
        remoteState: "idle",
        remoteProfileId: null,
      });
    }
  });

  it("drops a remote rejection that lands after the scope went local", async () => {
    let release: (error: Error) => void = () => {};
    const pending = new Promise<DirListing>((_resolve, reject) => {
      release = reject;
    });
    const listDir = vi.fn(() => pending);

    useAppStore.setState({
      workspaceScope: "remote",
      remoteState: "connected",
      remoteProfileId: "p1",
    });
    try {
      renderTree(
        <WorkspaceTree root="/srv/proj" listDir={listDir} onOpenFile={() => {}} />,
      );
      await waitFor(() => expect(listDir).toHaveBeenCalledTimes(1));

      // Disconnecting restores the local scope; the backend's then-moot answer to a
      // request nobody is making must not paint the freshly local panel red.
      useAppStore.setState({ workspaceScope: "local" });
      // Flushing is the whole point: `waitFor` checks synchronously first, so without
      // this the assertions below run before the rejection reaches the catch and the
      // test passes whether or not the guard exists.
      await act(async () => {
        release(new Error("此操作只在远程工作区模式下可用"));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(screen.queryByRole("alert")).toBeNull();
      expect(
        screen.queryByText("此操作只在远程工作区模式下可用"),
      ).not.toBeInTheDocument();
    } finally {
      useAppStore.setState({
        workspaceScope: "local",
        remoteState: "idle",
        remoteProfileId: null,
      });
    }
  });

  it("drops a remote rejection that lands inside the disconnect window", async () => {
    let release: (error: Error) => void = () => {};
    const pending = new Promise<DirListing>((_resolve, reject) => {
      release = reject;
    });
    const listDir = vi.fn(() => pending);

    useAppStore.setState({
      workspaceScope: "remote",
      remoteState: "connected",
      remoteProfileId: "p1",
    });
    try {
      renderTree(
        <WorkspaceTree root="/srv/proj" listDir={listDir} onOpenFile={() => {}} />,
      );
      await waitFor(() => expect(listDir).toHaveBeenCalledTimes(1));

      // `disconnectRemote` stops the child and clears the connection *before* it awaits
      // the scope handover (store.ts:2249 then :2257), so for that window the scope still
      // reads "remote" while every remote command is already refused. A rejection landing
      // here is the common case, not the exotic one.
      useAppStore.setState({ remoteState: "idle", remoteProfileId: null });
      await act(async () => {
        release(new Error("此操作只在远程工作区模式下可用"));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(screen.queryByRole("alert")).toBeNull();
      // And the node must not be left spinning: nothing else clears `loading` once the
      // request is discarded, and a stranded flag blocks `load()` for the root.
      expect(screen.queryByText("加载中…")).not.toBeInTheDocument();
    } finally {
      useAppStore.setState({
        workspaceScope: "local",
        remoteState: "idle",
        remoteProfileId: null,
      });
    }
  });

  it("keeps a remote refusal that lands while the session is still browseable", async () => {
    let release: (error: Error) => void = () => {};
    const pending = new Promise<DirListing>((_resolve, reject) => {
      release = reject;
    });
    const listDir = vi.fn(() => pending);

    useAppStore.setState({
      workspaceScope: "remote",
      remoteState: "connected",
      remoteProfileId: "p1",
    });
    try {
      renderTree(
        <WorkspaceTree root="/srv/proj" listDir={listDir} onOpenFile={() => {}} />,
      );
      await waitFor(() => expect(listDir).toHaveBeenCalledTimes(1));

      // The mirror case: the gate is still open, so the refusal is the real answer to a
      // question the user asked and must be shown, not swallowed.
      await act(async () => {
        release(new Error("路径超出了允许的范围"));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(screen.getByRole("alert")).toHaveTextContent("路径超出了允许的范围");
    } finally {
      useAppStore.setState({
        workspaceScope: "local",
        remoteState: "idle",
        remoteProfileId: null,
      });
    }
  });

  // R4c: the workspace tree is part of the remote surface, so its toolbar copy
  // has to parse in English too. The EN entries are load-bearing: without them
  // the buttons keep the Chinese labels and the lookups below fail.
  it("renders the English copy when the language is English", async () => {
    setLanguage("en");
    try {
      renderTree(
        <WorkspaceTree
          root="C:/proj"
          listDir={makeLoader()}
          onOpenFile={() => {}}
        />,
      );
      fireEvent.click(await screen.findByText("src"));
      await screen.findByText("main.rs");

      expect(
        screen.getByRole("button", { name: "Refresh file tree" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Collapse" }),
      ).toBeInTheDocument();
    } finally {
      setLanguage("zh");
    }
  });
});
