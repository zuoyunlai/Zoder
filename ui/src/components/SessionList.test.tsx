import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import type { InitializeResponse, SessionInfo } from "@agentclientprotocol/sdk";
import {
  recordCapabilityProbe,
  resetCapabilityProbes,
} from "../backendCapabilities";
import { createProject } from "../projects";
import { resetAll, setBinding } from "../shortcuts/store";
import { useAppStore } from "../state/store";
import { SessionList } from "./SessionList";

const one = createProject("C:\\work\\one", "One");
const two = createProject("C:\\work\\two", "Two");
const sessions = [
  { sessionId: "s1", cwd: "C:\\work\\one", title: "Alpha", updatedAt: "2026-12-03" },
  { sessionId: "s2", cwd: "C:\\work\\two", title: "Beta", updatedAt: "2026-12-02" },
  { sessionId: "s3", cwd: "C:\\extra", title: "Extra", updatedAt: "2026-12-01" },
] as SessionInfo[];

/** Keeps the sidebar non-empty so the archive footer has something to show. */
const archivedSession = {
  sessionId: "s9",
  cwd: "C:\\work\\one",
  title: "Zeta",
  updatedAt: "2026-12-01",
  _meta: { archivedAt: "2026-12-04" },
} as SessionInfo;

const GOOSE_INFO: InitializeResponse = {
  protocolVersion: 1,
  agentInfo: { name: "goose", version: "1.62.0" },
  agentCapabilities: { _meta: { goose: {} } } as never,
};

const CLAUDE_INFO: InitializeResponse = {
  protocolVersion: 1,
  agentInfo: { name: "claude", version: "1.0.0" },
  agentCapabilities: {},
};

function useBackend(info: InitializeResponse | null): void {
  useAppStore.setState({
    backendInfo: info,
    backendStatus: info
      ? { generation: 1, activeId: "test", kind: "bundled", state: "ready" }
      : null,
  });
}

function renderList(overrides: Partial<ComponentProps<typeof SessionList>> = {}) {
  const props = {
    projects: [one, two],
    sessions,
    currentId: null,
    activePath: "C:\\work\\one",
    onOpen: () => {},
    onNewSession: () => {},
    onRename: () => {},
    onDelete: () => {},
    onExport: () => {},
    onExportHtml: () => {},
    onExportHtmlAs: () => {},
    onArchive: () => {},
    onNewProject: () => {},
    ...overrides,
  };
  return render(<SessionList {...props} />);
}

describe("SessionList", () => {
  afterEach(() => {
    cleanup();
    resetCapabilityProbes();
    resetAll();
    useBackend(null);
  });

  it("advertises the new-session and rename keys on their controls", () => {
    renderList();

    const cta = screen.getByRole("button", { name: "新建会话 (Ctrl+N)" });
    expect(cta).toHaveAttribute("title", "新建会话 (Ctrl+N)");
    expect(cta).toHaveAttribute("aria-label", "新建会话 (Ctrl+N)");
    expect(cta).toHaveAttribute("aria-keyshortcuts", "Control+N");

    const groupPlus = screen.getByRole("button", {
      name: "在 One 新建会话 (Ctrl+N)",
    });
    expect(groupPlus).toHaveAttribute(
      "title",
      "在此工作区新建会话 (Ctrl+N)",
    );
    expect(groupPlus).toHaveAttribute(
      "aria-label",
      "在 One 新建会话 (Ctrl+N)",
    );
    expect(groupPlus).toHaveAttribute("aria-keyshortcuts", "Control+N");

    fireEvent.click(screen.getByRole("button", { name: "会话操作 Alpha" }));
    const rename = within(screen.getByTestId("session-menu")).getByRole(
      "button",
      { name: "重命名 (F2)" },
    );
    expect(rename).toHaveAttribute("title", "重命名 (F2)");
    expect(rename).toHaveAttribute("aria-label", "重命名 (F2)");
    expect(rename).toHaveAttribute("aria-keyshortcuts", "F2");
  });

  it("says unbound and drops aria-keyshortcuts when the key is removed", () => {
    setBinding("session.new", null);
    renderList();

    const cta = screen.getByRole("button", { name: "新建会话 (未绑定)" });
    expect(cta).toHaveAttribute("title", "新建会话 (未绑定)");
    expect(cta).toHaveAttribute("aria-label", "新建会话 (未绑定)");
    expect(cta).not.toHaveAttribute("aria-keyshortcuts");

    const groupPlus = screen.getByRole("button", {
      name: "在 One 新建会话 (未绑定)",
    });
    expect(groupPlus).toHaveAttribute(
      "title",
      "在此工作区新建会话 (未绑定)",
    );
    expect(groupPlus).toHaveAttribute(
      "aria-label",
      "在 One 新建会话 (未绑定)",
    );
    expect(groupPlus).not.toHaveAttribute("aria-keyshortcuts");
  });

  it("shows a spinner for a background running session", () => {
    renderList({ runningIds: ["s1"] });

    expect(screen.getByLabelText("生成中")).toBeInTheDocument();
  });

  it("prioritizes the permission indicator over the running spinner", () => {
    renderList({
      runningIds: ["s1"],
      attentionBySession: { s1: ["permission"] },
    });

    expect(screen.getByLabelText("等待审批")).toBeInTheDocument();
    expect(screen.queryByLabelText("生成中")).not.toBeInTheDocument();
  });

  it("labels the session row with its title and status", () => {
    renderList({ attentionBySession: { s1: ["permission"] } });

    expect(
      screen.getByRole("button", { name: "Alpha，等待审批" }),
    ).toBeInTheDocument();
  });

  it("groups sessions by project and opens the clicked one", () => {
    const onOpen = vi.fn();
    renderList({ onOpen });

    expect(screen.getByText("One")).toBeInTheDocument();
    expect(screen.getByText("Two")).toBeInTheDocument();
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.getByText("Beta")).toBeInTheDocument();
    expect(screen.getByText("Extra")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Beta"));
    expect(onOpen).toHaveBeenCalledWith(sessions[1]);
  });

  it("collapses a project group", () => {
    renderList();

    fireEvent.click(screen.getByText("Two"));
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Two"));
    expect(screen.getByText("Beta")).toBeInTheDocument();
  });

  it("filters sessions and projects by search", () => {
    renderList();

    fireEvent.change(screen.getByLabelText("搜索会话"), {
      target: { value: "Beta" },
    });
    expect(screen.getByText("Beta")).toBeInTheDocument();
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
    expect(screen.queryByText("Extra")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("搜索会话"), {
      target: { value: "Two" },
    });
    expect(screen.getByText("Beta")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("搜索会话"), {
      target: { value: "zzz" },
    });
    expect(screen.getByText(/未找到匹配的会话/)).toBeInTheDocument();
  });

  it("starts a session in the chosen project or a new project", () => {
    const onNewSession = vi.fn();
    const onNewProject = vi.fn();
    renderList({ onNewSession, onNewProject });

    fireEvent.click(screen.getByRole("button", { name: /^在 One 新建会话/ }));
    expect(onNewSession).toHaveBeenCalledWith(one);

    fireEvent.click(screen.getByRole("button", { name: "新建工作区" }));
    expect(onNewProject).toHaveBeenCalled();
  });

  it("offers rename, export, and delete actions in the session menu", () => {
    const onRename = vi.fn();
    const onDelete = vi.fn();
    const onExport = vi.fn();
    renderList({ onRename, onDelete, onExport });

    fireEvent.click(
      screen.getByRole("button", { name: "会话操作 Alpha" }),
    );
    fireEvent.click(screen.getByText("导出 Markdown"));
    expect(onExport).toHaveBeenCalledWith(sessions[0]);

    fireEvent.click(
      screen.getByRole("button", { name: "会话操作 Alpha" }),
    );
    fireEvent.click(screen.getByText("重命名"));
    expect(onRename).toHaveBeenCalledWith(sessions[0]);

    fireEvent.click(
      screen.getByRole("button", { name: "会话操作 Alpha" }),
    );
    fireEvent.click(screen.getByText("删除会话"));
    expect(onDelete).toHaveBeenCalledWith(sessions[0]);
  });

  it("offers an HTML export action in the session menu", () => {
    const onExportHtml = vi.fn();
    renderList({ onExportHtml });

    fireEvent.click(
      screen.getByRole("button", { name: "会话操作 Alpha" }),
    );
    fireEvent.click(screen.getByText("导出 HTML"));
    expect(onExportHtml).toHaveBeenCalledWith(sessions[0]);
  });

  it("offers an HTML save-as action in the session menu", () => {
    const onExportHtmlAs = vi.fn();
    renderList({ onExportHtmlAs });

    fireEvent.click(
      screen.getByRole("button", { name: "会话操作 Alpha" }),
    );
    fireEvent.click(screen.getByText("导出为 HTML 到…"));
    expect(onExportHtmlAs).toHaveBeenCalledWith(sessions[0]);
  });

  it("pins a session and keeps it above the others", () => {
    window.localStorage.clear();
    const view = renderList();

    fireEvent.click(screen.getByRole("button", { name: "置顶 Alpha" }));
    const titles = screen
      .getAllByText(/^(Alpha|Beta|Extra)$/)
      .map((element) => element.textContent);
    expect(titles[0]).toBe("Alpha");
    expect(
      screen.getByRole("button", { name: "取消置顶 Alpha" }),
    ).toBeInTheDocument();

    view.unmount();
    window.localStorage.clear();
  });

  it("keeps pinned sessions separate per backend", () => {
    window.localStorage.clear();
    const alpha = renderList({ backendId: "alpha" });
    fireEvent.click(screen.getByRole("button", { name: "置顶 Alpha" }));
    alpha.unmount();

    const beta = renderList({ backendId: "beta" });
    expect(screen.getByRole("button", { name: "置顶 Alpha" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "取消置顶 Alpha" }),
    ).not.toBeInTheDocument();
    beta.unmount();
    window.localStorage.clear();
  });

  it("shows a summary card on hover", () => {
    renderList();
    const row = screen.getByText("Alpha").closest("div.group");
    expect(row).not.toBeNull();
    fireEvent.mouseEnter(row as Element);

    expect(screen.getByText("C:\\work\\one")).toBeInTheDocument();
    expect(screen.getByText("空闲")).toBeInTheDocument();

    fireEvent.mouseLeave(row as Element);
    expect(screen.queryByText("C:\\work\\one")).not.toBeInTheDocument();
  });

  it("moves a session to another workspace", () => {
    const onMoveSession = vi.fn();
    renderList({
      onMoveSession,
      workspaces: [
        { name: "One", path: "C:\\work\\one" },
        { name: "Two", path: "C:\\work\\two" },
      ],
    });

    fireEvent.click(
      screen.getByRole("button", { name: "会话操作 Alpha" }),
    );
    fireEvent.click(screen.getByText("移动到工作区"));

    const menu = screen.getByTestId("session-menu");
    expect(within(menu).queryByText("One")).not.toBeInTheDocument();
    fireEvent.click(within(menu).getByText("Two"));
    expect(onMoveSession).toHaveBeenCalledWith("s1", "C:\\work\\two");
  });

  it("opens the session menu on right click", () => {
    const onRename = vi.fn();
    renderList({ onRename });
    const row = screen.getByText("Alpha").closest("div.group");

    fireEvent.contextMenu(row as Element);

    const menu = screen.getByTestId("session-menu");
    expect(within(menu).getByText("重命名")).toBeInTheDocument();
    fireEvent.click(within(menu).getByText("重命名"));
    expect(onRename).toHaveBeenCalledWith(sessions[0]);
  });

  it("copies the session id from the menu", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderList();

    fireEvent.click(
      screen.getByRole("button", { name: "会话操作 Alpha" }),
    );
    fireEvent.click(screen.getByText("复制 Session ID"));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("s1"));
    expect(await screen.findByText("已复制")).toBeInTheDocument();
  });

  it("archives a session from its row", () => {
    const onArchive = vi.fn();
    renderList({ onArchive });

    fireEvent.click(screen.getByRole("button", { name: "归档 Alpha" }));

    expect(onArchive).toHaveBeenCalledWith(sessions[0]);
  });

  it("keeps archived sessions out of the sidebar list", () => {
    const archived = {
      ...sessions[0],
      _meta: { archivedAt: "2026-12-04T00:00:00Z" },
    } as SessionInfo;
    const onManageArchives = vi.fn();
    renderList({
      sessions: [archived, sessions[1]],
      onManageArchives,
    });

    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
    expect(screen.getByText("Beta")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /已归档/ }));
    expect(onManageArchives).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
  });

  it("remembers collapsed projects across mounts", () => {
    window.localStorage.clear();
    const { unmount } = renderList();

    fireEvent.click(screen.getByText("Two"));
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
    unmount();

    renderList();
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
    window.localStorage.clear();
  });

  it("shows message counts from session metadata", () => {
    const counted = {
      ...sessions[0],
      _meta: { messageCount: 12 },
    } as SessionInfo;
    renderList({ sessions: [counted] });

    const row = screen.getByText("Alpha").closest("div.group");
    fireEvent.mouseEnter(row as Element);
    expect(screen.getByText(/12 条消息/)).toBeInTheDocument();
  });

  it("uses backend results when the search matches message content", async () => {
    const onSearchSessions = vi.fn().mockResolvedValue([sessions[2]]);
    renderList({ onSearchSessions });

    fireEvent.change(screen.getByLabelText("搜索会话"), {
      target: { value: "needle" },
    });

    expect(await screen.findByText("Extra")).toBeInTheDocument();
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
    expect(onSearchSessions).toHaveBeenCalledWith("needle");
  });

  it("offers a workspace menu with management actions", () => {
    const onCopyWorkspace = vi.fn();
    const onDeleteWorkspace = vi.fn();
    renderList({
      onCopyWorkspace,
      onDeleteWorkspace,
      onRenameWorkspace: () => {},
    });

    fireEvent.click(
      screen.getByRole("button", { name: "工作区操作 One" }),
    );
    expect(screen.getByText("重命名")).toBeInTheDocument();
    expect(screen.getByText("在文件夹显示")).toBeInTheDocument();
    expect(screen.getByText("打开目录")).toBeInTheDocument();
    expect(screen.getByText("归档工作区")).toBeInTheDocument();

    fireEvent.click(screen.getByText("复制目录"));
    expect(onCopyWorkspace).toHaveBeenCalledWith("C:\\work\\one");

    fireEvent.click(
      screen.getByRole("button", { name: "工作区操作 One" }),
    );
    fireEvent.click(screen.getByText("删除工作区"));
    expect(onDeleteWorkspace).toHaveBeenCalledWith("C:\\work\\one");
  });

  it("opens the workspace menu on right click", () => {
    renderList({ onRenameWorkspace: () => {}, onCopyWorkspace: vi.fn() });

    fireEvent.contextMenu(screen.getByText("One"));

    expect(screen.getByText("归档工作区")).toBeInTheDocument();
    expect(screen.getByText("打开目录")).toBeInTheDocument();
  });

  it("shows one archived entry with the combined count", () => {
    renderList({
      sessions: [
        sessions[0],
        {
          ...sessions[1],
          _meta: { archivedAt: "2026-12-04T00:00:00Z" },
        } as SessionInfo,
      ],
      archivedWorkspaces: ["C:\\work\\old"],
      onManageArchives: () => {},
    });

    expect(
      screen.getByRole("button", { name: /已归档/ }),
    ).toHaveTextContent("2");
  });

  it("shows an empty state without projects", () => {
    renderList({ projects: [], sessions: [] });
    expect(screen.getByText(/还没有工作区/)).toBeInTheDocument();
  });

  it("offers archive management when archived items exist", () => {
    const onManageArchives = vi.fn();
    renderList({
      sessions: [
        {
          sessionId: "s1",
          cwd: "C:\\work\\one",
          title: "Alpha",
          updatedAt: "2026-12-03",
          _meta: { archivedAt: "2026-12-04" },
        },
      ] as SessionInfo[],
      archivedWorkspaces: ["C:\\work\\old"],
      onManageArchives,
    });

    fireEvent.click(screen.getByRole("button", { name: /已归档/ }));
    expect(onManageArchives).toHaveBeenCalledTimes(1);
  });

  it("hides archive management when nothing is archived", () => {
    renderList({ onManageArchives: () => {} });
    expect(
      screen.queryByRole("button", { name: /已归档/ }),
    ).not.toBeInTheDocument();
  });

  it("keeps session ops visible on a goose backend", () => {
    useBackend(GOOSE_INFO);
    renderList({
      sessions: [sessions[0], archivedSession],
      archivedWorkspaces: ["C:\\work\\old"],
      onManageArchives: () => {},
    });

    fireEvent.click(screen.getByRole("button", { name: "会话操作 Alpha" }));
    const menu = screen.getByTestId("session-menu");
    expect(within(menu).getByText("重命名")).toBeInTheDocument();
    expect(within(menu).getByText("导出 Markdown")).toBeInTheDocument();
    expect(within(menu).getByText("导出 HTML")).toBeInTheDocument();
    expect(within(menu).getByText("导出为 HTML 到…")).toBeInTheDocument();
    expect(within(menu).getByText("移动到工作区")).toBeInTheDocument();
    expect(within(menu).getByText("归档会话")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "归档 Alpha" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /已归档/ })).toBeInTheDocument();
  });

  it("hides session ops on a backend without them", () => {
    useBackend(CLAUDE_INFO);
    recordCapabilityProbe("sessionOps", false);
    renderList({
      sessions: [sessions[0], archivedSession],
      workspaces: [
        { name: "One", path: "C:\\work\\one" },
        { name: "Two", path: "C:\\work\\two" },
      ],
      onManageArchives: () => {},
    });

    fireEvent.click(screen.getByRole("button", { name: "会话操作 Alpha" }));
    const menu = screen.getByTestId("session-menu");
    expect(within(menu).queryByText("重命名")).not.toBeInTheDocument();
    expect(within(menu).queryByText("导出 Markdown")).not.toBeInTheDocument();
    expect(within(menu).queryByText("移动到工作区")).not.toBeInTheDocument();
    expect(within(menu).queryByText("归档会话")).not.toBeInTheDocument();
    // HTML exports only read the loaded session, so they stay on any backend.
    expect(within(menu).getByText("导出 HTML")).toBeInTheDocument();
    expect(within(menu).getByText("导出为 HTML 到…")).toBeInTheDocument();
    // Local-only items stay.
    expect(within(menu).getByText("置顶会话")).toBeInTheDocument();
    expect(within(menu).getByText("复制 Session ID")).toBeInTheDocument();
    expect(within(menu).getByText("删除会话")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "归档 Alpha" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /已归档/ }),
    ).not.toBeInTheDocument();
  });
});
