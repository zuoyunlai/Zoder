import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent,  screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import { createProject } from "../projects";
import { useAppStore } from "../state/store";
import { ArchiveManager } from "./ArchiveManager";

import { renderWithShortcuts as render } from "../test-utils";

const projects = [createProject("C:\\work\\one", "One")];
const sessions = [
  {
    sessionId: "a1",
    cwd: "C:\\work\\one",
    title: "Archived A",
    updatedAt: "2026-12-03T08:00:00Z",
    _meta: { archivedAt: "2026-12-04T00:00:00Z" },
  },
  {
    sessionId: "a2",
    cwd: "C:/work/old",
    title: "Archived B",
    updatedAt: "2026-12-02T08:00:00Z",
    _meta: { archivedAt: "2026-12-04T00:00:00Z" },
  },
  {
    sessionId: "a3",
    cwd: "C:\\extra",
    title: "Archived C",
    updatedAt: "not-a-date",
    _meta: { archivedAt: "2026-12-04T00:00:00Z" },
  },
  {
    sessionId: "s1",
    cwd: "C:\\work\\one",
    title: "Active",
    updatedAt: "2026-12-05T08:00:00Z",
  },
] as SessionInfo[];
const archivedWorkspaces = ["C:\\work\\old"];

function renderManager(
  overrides: Partial<ComponentProps<typeof ArchiveManager>> = {},
) {
  const props = {
    open: true,
    onClose: () => {},
    sessions,
    projects,
    archivedWorkspaces,
    onOpenSession: () => {},
    onUnarchiveSession: () => {},
    onDeleteSession: () => {},
    onUnarchiveWorkspace: () => {},
    ...overrides,
  };
  return render(<ArchiveManager {...props} />);
}

describe("ArchiveManager", () => {
  afterEach(cleanup);

  it("lists archived chats only, including chats under archived workspaces", () => {
    renderManager();
    expect(screen.getByText("Archived A")).toBeInTheDocument();
    expect(screen.getByText("Archived B")).toBeInTheDocument();
    expect(screen.getByText("Archived C")).toBeInTheDocument();
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
    expect(screen.getByText("extra")).toBeInTheDocument();
  });

  it("filters both groups case-insensitively", () => {
    renderManager();
    const search = screen.getByPlaceholderText("搜索归档…");

    fireEvent.change(search, { target: { value: "archived b" } });
    expect(screen.queryByText("Archived A")).not.toBeInTheDocument();
    expect(screen.getByText("Archived B")).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "OLD" } });
    expect(screen.getByLabelText("恢复工作区 old")).toBeInTheDocument();
  });

  it("disables restore for chats whose workspace is archived", () => {
    renderManager();
    expect(screen.getByLabelText("恢复 Archived A")).toBeEnabled();
    expect(screen.getByLabelText("恢复 Archived B")).toBeDisabled();
    expect(screen.getAllByText("所在工作区已归档").length).toBeGreaterThan(0);
  });

  it("opens, restores, and deletes the chosen chat", () => {
    const onOpenSession = vi.fn();
    const onUnarchiveSession = vi.fn();
    const onDeleteSession = vi.fn();
    const onClose = vi.fn();
    renderManager({
      onOpenSession,
      onUnarchiveSession,
      onDeleteSession,
      onClose,
    });

    fireEvent.click(screen.getByLabelText("打开 Archived A"));
    expect(onOpenSession).toHaveBeenCalledWith(sessions[0]);
    expect(onClose).toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("恢复 Archived A"));
    expect(onUnarchiveSession).toHaveBeenCalledWith(sessions[0]);

    fireEvent.click(screen.getByLabelText("删除 Archived A"));
    expect(onDeleteSession).toHaveBeenCalledWith(sessions[0]);
  });

  it("shows the chat count and restores a workspace", () => {
    const onUnarchiveWorkspace = vi.fn();
    renderManager({ onUnarchiveWorkspace });

    expect(screen.getByText("名下 1 个会话")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("恢复工作区 old"));
    expect(onUnarchiveWorkspace).toHaveBeenCalledWith("C:\\work\\old");
  });

  it("deduplicates workspace paths that differ only in separators or case", () => {
    renderManager({ archivedWorkspaces: ["C:\\work\\old", "c:/work/old"] });
    expect(screen.getAllByLabelText("恢复工作区 old")).toHaveLength(1);
  });

  /**
   * ArchiveManager is one of the two places the original defect survived a scope fix
   * elsewhere: rows are deduplicated by key and sessions are counted by key, so dropping
   * the scope argument at either call site merges remote spellings that TECH.md:108 says
   * must stay apart, or loses the chat count under the surviving row.
   */
  it("keeps remote rows apart and still counts their chats under remote scope", () => {
    useAppStore.setState({ workspaceScope: "remote" });
    try {
      renderManager({
        archivedWorkspaces: ["/srv/Proj", "/srv/proj"],
        sessions: [
          {
            sessionId: "r1",
            cwd: "/srv/Proj",
            title: "Archived R",
            updatedAt: "2026-12-04T08:00:00Z",
            _meta: { archivedAt: "2026-12-05T00:00:00Z" },
          },
        ] as SessionInfo[],
      });

      expect(screen.getAllByLabelText(/恢复工作区/)).toHaveLength(2);
      // The second row survives under its own spelling: the local rule would have
      // folded "/srv/proj" into the "/srv/Proj" row and left only one of the two.
      expect(screen.getByText("proj")).toBeInTheDocument();
      expect(screen.getByText("名下 1 个会话")).toBeInTheDocument();
      expect(screen.getByText("Archived R")).toBeInTheDocument();
      // Third scope-dependent call site: the chat row looks its workspace up in the
      // archived key set, so a missing scope turns "restore is blocked" back on.
      expect(screen.getByLabelText("恢复 Archived R")).toBeDisabled();
      expect(screen.getByText("所在工作区已归档")).toBeInTheDocument();
    } finally {
      useAppStore.setState({ workspaceScope: "local" });
    }
  });

  /**
   * The chat row also looks its workspace up in the project list, and that
   * lookup has to be scoped like every other key here: the local rule folds
   * "/srv/Proj" onto "/srv/proj", so an unscoped lookup would answer with the
   * project row and print its name where the remote path's own folder name
   * belongs.
   */
  it("keeps the chat row's workspace lookup on the remote scope", () => {
    useAppStore.setState({ workspaceScope: "remote" });
    try {
      renderManager({
        archivedWorkspaces: [],
        projects: [createProject("/srv/proj", "Custom Name")],
        sessions: [
          {
            sessionId: "r1",
            cwd: "/srv/Proj",
            title: "Archived R",
            updatedAt: "2026-12-04T08:00:00Z",
            _meta: { archivedAt: "2026-12-05T00:00:00Z" },
          },
        ] as SessionInfo[],
      });

      // "/srv/Proj" and "/srv/proj" are two different directories on the
      // remote host, so the chat row shows the path's own name.
      expect(screen.getByText("Proj")).toBeInTheDocument();
      expect(screen.queryByText("Custom Name")).not.toBeInTheDocument();
    } finally {
      useAppStore.setState({ workspaceScope: "local" });
    }
  });

  it("shows empty states when nothing is archived", () => {
    renderManager({
      sessions: [
        { sessionId: "s1", cwd: "C:\\work\\one", title: "Active" },
      ] as SessionInfo[],
      archivedWorkspaces: [],
    });
    expect(screen.getByText("暂无归档会话")).toBeInTheDocument();
    expect(screen.getByText("暂无归档工作区")).toBeInTheDocument();
  });

  it("closes from the close button", () => {
    const onClose = vi.fn();
    renderManager({ onClose });
    fireEvent.click(screen.getByLabelText("关闭"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape and consumes the key", () => {
    const onClose = vi.fn();
    renderManager({ onClose });

    expect(
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
    ).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("restores focus to the opener when closed", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    const view = renderManager();
    expect(
      screen.getByRole("dialog").contains(document.activeElement),
    ).toBe(true);
    view.rerender(
      <ArchiveManager
        open={false}
        onClose={() => {}}
        sessions={[]}
        projects={[]}
        archivedWorkspaces={[]}
        onOpenSession={() => {}}
        onUnarchiveSession={() => {}}
        onDeleteSession={() => {}}
        onUnarchiveWorkspace={() => {}}
      />,
    );
    expect(trigger).toHaveFocus();
    trigger.remove();
  });
});
