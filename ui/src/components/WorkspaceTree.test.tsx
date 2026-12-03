import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { DirEntry } from "../workspace";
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

describe("WorkspaceTree", () => {
  afterEach(cleanup);

  it("loads the root and expands directories lazily without refetching", async () => {
    const listDir = makeLoader();
    render(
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

  it("opens a file through the callback", async () => {
    const onOpenFile = vi.fn();
    render(
      <WorkspaceTree
        root="C:/proj"
        listDir={makeLoader()}
        onOpenFile={onOpenFile}
      />,
    );

    fireEvent.click(await screen.findByText("README.md"));
    expect(onOpenFile).toHaveBeenCalledWith("README.md");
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

    render(
      <WorkspaceTree root="C:/proj" listDir={listDir} onOpenFile={() => {}} />,
    );

    fireEvent.click(await screen.findByText("src"));
    const retry = await screen.findByText("加载失败，重试");
    fireEvent.click(retry);

    expect(await screen.findByText("main.rs")).toBeInTheDocument();
  });
});
