import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import type { DirEntry, DirListing } from "../workspace";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";
import { useAppStore } from "../state/store";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: unknown) => ""),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => mocks.invoke(...(args as [string, unknown?])),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
}));

import { WorkspaceTree } from "./WorkspaceTree";

const rootEntries: DirEntry[] = [
  { name: "src", path: "src", isDir: true },
  { name: "README.md", path: "README.md", isDir: false },
];

function listing(entries: DirEntry[]): DirListing {
  return { entries, truncated: false };
}

/** The tree contributes a `dialog` entry through `useShortcutScope`, which needs a provider. */
function renderInProvider(ui: ReactElement) {
  return render(<ShortcutProvider commands={[]}>{ui}</ShortcutProvider>);
}

function renderTree(onOpenFile = vi.fn()) {
  const listDir = vi.fn(async (relative: string) =>
    listing(relative === "" ? rootEntries : []),
  );
  renderInProvider(
    <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={onOpenFile} />,
  );
  return { listDir, onOpenFile };
}

function submitName(name: string) {
  fireEvent.change(screen.getByLabelText("名称"), {
    target: { value: name },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
}

describe("WorkspaceTree file actions", () => {
  beforeEach(() => window.localStorage.clear());

  afterEach(() => {
    cleanup();
    mocks.invoke.mockClear();
    vi.restoreAllMocks();
  });

  it("creates a file at the workspace root and opens it", async () => {
    const { onOpenFile } = renderTree();
    await screen.findByText("README.md");

    fireEvent.click(screen.getByRole("button", { name: "新建文件" }));
    submitName("new.txt");

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("create_workspace_entry", {
        workspace: "C:/proj",
        relative: "new.txt",
        isDir: false,
      }),
    );
    expect(onOpenFile).toHaveBeenCalledWith("new.txt");
  });

  it("creates entries inside the selected directory", async () => {
    renderTree();
    await screen.findByText("src");

    fireEvent.click(screen.getByText("src"));
    fireEvent.click(screen.getByRole("button", { name: "新建文件" }));
    submitName("main.ts");

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("create_workspace_entry", {
        workspace: "C:/proj",
        relative: "src/main.ts",
        isDir: false,
      }),
    );
  });

  it("renames the selected entry", async () => {
    renderTree();
    fireEvent.click(await screen.findByText("README.md"));

    fireEvent.click(screen.getByRole("button", { name: "重命名" }));
    submitName("GUIDE.md");

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("rename_workspace_entry", {
        workspace: "C:/proj",
        from: "README.md",
        to: "GUIDE.md",
      }),
    );
  });

  it("deletes the selected entry after confirmation", async () => {
    renderTree();
    fireEvent.click(await screen.findByText("src"));

    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("delete_workspace_entry", {
        workspace: "C:/proj",
        relative: "src",
      }),
    );
  });

  it("clears the selection when the workspace changes", async () => {
    const listDir = vi.fn(async (relative: string) =>
      listing(relative === "" ? rootEntries : []),
    );
    const view = renderInProvider(
      <WorkspaceTree
        root="C:/proj"
        listDir={listDir}
        onOpenFile={() => {}}
      />,
    );
    fireEvent.click(await screen.findByText("src"));
    expect(screen.getByRole("button", { name: "删除" })).not.toBeDisabled();

    view.rerender(
      <ShortcutProvider commands={[]}>
        <WorkspaceTree
          root="C:/other"
          listDir={listDir}
          onOpenFile={() => {}}
        />
      </ShortcutProvider>,
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "删除" })).toBeDisabled(),
    );
  });

  it("opens a context menu with entry actions and copies the full path", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderTree();
    const file = await screen.findByText("README.md");

    fireEvent.contextMenu(file);
    expect(screen.getByText("复制路径")).toBeInTheDocument();
    expect(screen.getByText("在文件夹显示")).toBeInTheDocument();

    fireEvent.click(screen.getByText("复制路径"));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("C:/proj/README.md"),
    );
  });

  it("opens a file with the default app from the context menu", async () => {
    renderTree();
    const file = await screen.findByText("README.md");

    fireEvent.contextMenu(file);
    fireEvent.click(screen.getByText("用系统默认程序打开"));

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("open_path", {
        path: "C:/proj/README.md",
      }),
    );
  });

  it("offers create actions for a directory in the context menu", async () => {
    renderTree();
    const directory = await screen.findByText("src");

    fireEvent.contextMenu(directory);

    expect(screen.getByText("新建文件")).toBeInTheDocument();
    expect(screen.getByText("新建文件夹")).toBeInTheDocument();
  });

  it("keeps rename and delete disabled without a selection", async () => {
    renderTree();
    await screen.findByText("README.md");

    expect(screen.getByRole("button", { name: "重命名" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除" })).toBeDisabled();
  });

  it("disables OS entries and copies the remote path verbatim", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    useAppStore.setState({ workspaceScope: "remote" });
    try {
      const listDir = vi.fn(async (relative: string) =>
        listing(
          relative === ""
            ? [
                {
                  name: "README.md",
                  path: "/srv/proj/README.md",
                  isDir: false,
                },
              ]
            : [],
        ),
      );
      renderInProvider(
        <WorkspaceTree
          root="/srv/proj"
          listDir={listDir}
          onOpenFile={() => {}}
        />,
      );

      fireEvent.contextMenu(await screen.findByText("README.md"));
      // The backend already confined this path with `resolve_within`; the UI must not
      // join it onto the root again (SC-003).
      fireEvent.click(screen.getByText("复制路径"));
      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith("/srv/proj/README.md"),
      );

      fireEvent.contextMenu(screen.getByText("README.md"));
      expect(screen.getByText("在文件夹显示").closest("button")).toBeDisabled();
      expect(
        screen.getByText("用系统默认程序打开").closest("button"),
      ).toBeDisabled();
      expect(screen.getByText("重命名").closest("button")).toBeDisabled();
      expect(mocks.invoke).not.toHaveBeenCalledWith(
        "open_path",
        expect.anything(),
      );
    } finally {
      useAppStore.setState({ workspaceScope: "local" });
    }
  });
});
