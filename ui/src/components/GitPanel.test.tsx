import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { GitPanel } from "./GitPanel";
import { RightDock } from "./RightDock";
import { REMOTE_UNAVAILABLE_TEXT } from "../i18n";
import { useAppStore } from "../state/store";

const invoke = vi.fn(async (command: string) => {
  if (command === "workspace_git_status") {
    return {
      branch: "main",
      truncated: false,
      files: [
        {
          path: "src/main.rs",
          indexStatus: " ",
          worktreeStatus: "M",
          untracked: false,
          conflicted: false,
        },
      ],
    };
  }
  if (command === "workspace_git_log") {
    return [
      {
        hash: "abc",
        shortHash: "abc1234",
        subject: "initial commit",
        author: "dev",
        date: "now",
      },
    ];
  }
  if (command === "workspace_git_diff") {
    return "@@ -1 +1 @@\n-old\n+new";
  }
  return undefined;
});

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invoke(...(args as [string])),
}));

describe("GitPanel", () => {
  afterEach(() => {
    cleanup();
    useAppStore.setState({ workspaceScope: "local" });
  });

  it("lists changed files and shows their diff", async () => {
    render(<GitPanel workspace="C:/repo" />);

    expect(await screen.findByText("main")).toBeInTheDocument();
    expect(await screen.findByText("src/main.rs")).toBeInTheDocument();
    fireEvent.click(screen.getByText("src/main.rs"));

    expect(await screen.findByText("+new")).toBeInTheDocument();
    expect(screen.getByText("-old")).toBeInTheDocument();
    expect(screen.getByText("abc1234")).toBeInTheDocument();
  });

  it("shows disabled reason in remote scope", () => {
    useAppStore.setState({ workspaceScope: "remote" });
    render(<GitPanel workspace="C:/repo" />);

    expect(
      screen.getByText(REMOTE_UNAVAILABLE_TEXT),
    ).toBeInTheDocument();
    expect(screen.queryByText("main")).not.toBeInTheDocument();
  });
});

describe("RightDock", () => {
  it("switches from the home menu to Git and files", () => {
    const onModeChange = vi.fn();
    render(
      <RightDock
        workspace="C:/repo"
        listDir={async () => ({ entries: [], truncated: false })}
        selectedFile={null}
        fileContent={null}
        fileError={null}
        onOpenFile={() => {}}
        onCloseFile={() => {}}
        onClosePanel={() => {}}
        desktop
        mode="home"
        onModeChange={onModeChange}
        items={[]}
      />,
    );

    fireEvent.click(screen.getByText("Git"));
    expect(onModeChange).toHaveBeenCalledWith("git");
    fireEvent.click(screen.getByText("文件"));
    expect(onModeChange).toHaveBeenCalledWith("files");
  });
});
