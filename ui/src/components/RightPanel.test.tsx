import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: vi.fn(async () => undefined),
}));

import { RightPanel } from "./RightPanel";

const entries = [
  { name: "src", path: "src", isDir: true },
  { name: "README.md", path: "README.md", isDir: false },
];

function renderPanel(overrides: Partial<ComponentProps<typeof RightPanel>> = {}) {
  const props = {
    workspace: "G:\\work",
    listDir: async () => entries,
    selectedFile: null,
    fileContent: null,
    fileError: null,
    onOpenFile: () => {},
    onCloseFile: () => {},
    onClosePanel: () => {},
    desktop: true,
    ...overrides,
  };
  return render(<RightPanel {...props} />);
}

describe("RightPanel", () => {
  afterEach(cleanup);

  it("lists files and previews a selected file", async () => {
    const view = renderPanel();

    expect(await screen.findByText("README.md")).toBeInTheDocument();
    expect(screen.getByText("work")).toBeInTheDocument();

    view.rerender(
      <RightPanel
        workspace="G:\\work"
        listDir={async () => entries}
        selectedFile="README.md"
        fileContent="hello world"
        fileError={null}
        onOpenFile={() => {}}
        onCloseFile={() => {}}
        onClosePanel={() => {}}
        desktop
      />,
    );

    expect(screen.getByText(/hello world/)).toBeInTheDocument();
  });

  it("shows a read error and offers the default app", () => {
    renderPanel({ selectedFile: "README.md", fileError: "无法读取" });
    expect(screen.getByText("无法读取")).toBeInTheDocument();
    const open = screen.getByRole("button", {
      name: "用系统默认程序打开",
    });
    fireEvent.click(open);
    expect(open).toBeInTheDocument();
  });

  it("copies the full path of a search result", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderPanel({
      onSearchFiles: vi.fn().mockResolvedValue(["src/main.rs"]),
    });

    fireEvent.change(screen.getByLabelText("搜索文件"), {
      target: { value: "main" },
    });
    await screen.findByText("src/main.rs");

    fireEvent.click(
      screen.getAllByRole("button", { name: "复制路径" })[0],
    );

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("G:\\work\\src/main.rs"),
    );
  });

  it("searches files and opens a result", async () => {
    const onOpenFile = vi.fn();
    const onSearchFiles = vi
      .fn()
      .mockResolvedValue(["src/main.rs", "src/lib.rs"]);
    renderPanel({ onSearchFiles, onOpenFile });

    fireEvent.change(screen.getByLabelText("搜索文件"), {
      target: { value: "main" },
    });

    expect(await screen.findByText("src/main.rs")).toBeInTheDocument();
    fireEvent.click(screen.getByText("src/main.rs"));
    expect(onOpenFile).toHaveBeenCalledWith("src/main.rs");
  });
});
