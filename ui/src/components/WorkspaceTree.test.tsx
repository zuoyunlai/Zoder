import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import type { DirEntry } from "../workspace";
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

function makeLoader() {
  return vi.fn(async (relative: string) => tree[relative] ?? []);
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
    let releaseOld: (entries: DirEntry[]) => void = () => {};
    const oldListing = new Promise<DirEntry[]>((resolve) => {
      releaseOld = resolve;
    });
    const oldListDir = vi.fn((relative: string) =>
      relative === "" ? oldListing : Promise.resolve([]),
    );
    const newListDir = vi.fn(async () => [
      { name: "new.txt", path: "new.txt", isDir: false },
    ]);

    const { rerender } = renderTree(
      <WorkspaceTree root="C:/old" listDir={oldListDir} onOpenFile={() => {}} />,
    );
    rerender(
      <ShortcutProvider commands={[]}>
        <WorkspaceTree root="C:/new" listDir={newListDir} onOpenFile={() => {}} />
      </ShortcutProvider>,
    );
    expect(await screen.findByText("new.txt")).toBeInTheDocument();

    releaseOld([{ name: "old.txt", path: "old.txt", isDir: false }]);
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
      return tree[relative] ?? [];
    });

    renderTree(
      <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
    );

    fireEvent.click(await screen.findByText("src"));
    const retry = await screen.findByText("加载失败，重试");
    fireEvent.click(retry);

    expect(await screen.findByText("main.rs")).toBeInTheDocument();
  });

  it("disables mutation buttons and shows reason in remote scope", async () => {
    useAppStore.setState({ workspaceScope: "remote" });
    try {
      renderTree(
        <WorkspaceTree root="C:/proj" listDir={makeLoader()} onOpenFile={() => {}} />,
      );

      expect(await screen.findByText("README.md")).toBeInTheDocument();
      expect(
        screen.getByText("远程工作区模式下此功能不可用"),
      ).toBeInTheDocument();

      const newFile = screen.getByRole("button", { name: "新建文件" });
      const newFolder = screen.getByRole("button", { name: "新建文件夹" });
      expect(newFile).toBeDisabled();
      expect(newFolder).toBeDisabled();
      expect(newFile).toHaveAttribute(
        "title",
        "远程工作区模式下此功能不可用",
      );
    } finally {
      useAppStore.setState({ workspaceScope: "local" });
    }
  });
});
