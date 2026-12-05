import { useEffect, useState } from "react";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Folder,
  FolderOpen,
  FolderPlus,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { createProject, type Project } from "../projects";
import { useT } from "../i18n";
import { normalizeWorkspacePath, workspaceName } from "../workspace";

export interface SessionListProps {
  projects: Project[];
  sessions: SessionInfo[];
  currentId: string | null;
  activePath: string;
  onOpen: (session: SessionInfo) => void;
  onNewSession: (project: Project) => void;
  onRename: (session: SessionInfo) => void;
  onDelete: (session: SessionInfo) => void;
  onExport: (session: SessionInfo) => void;
  onArchive: (session: SessionInfo) => void;
  onUnarchive: (session: SessionInfo) => void;
  onNewProject: () => void;
  onSearchSessions?: (query: string) => Promise<SessionInfo[]>;
  onRenameWorkspace?: (project: Project) => void;
  onRevealWorkspace?: (path: string) => void;
  onCopyWorkspace?: (path: string) => void;
  onOpenWorkspace?: (path: string) => void;
  onArchiveWorkspace?: (path: string) => void;
  onDeleteWorkspace?: (path: string) => void;
  archivedWorkspaces?: string[];
  onUnarchiveWorkspace?: (path: string) => void;
  canCreateProject?: boolean;
}

interface SessionGroup {
  key: string;
  name: string;
  path: string;
  project: Project | null;
  sessions: SessionInfo[];
  visible: boolean;
}

function formatTime(value?: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function isArchived(session: SessionInfo): boolean {
  const value = session._meta?.archivedAt;
  return typeof value === "string" && value.length > 0;
}

function messageCount(session: SessionInfo): number | null {
  const value = session._meta?.messageCount;
  return typeof value === "number" ? value : null;
}

const COLLAPSED_KEY = "zoder.collapsedProjects";

function loadCollapsed(): Set<string> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((key) => typeof key === "string"));
    }
  } catch {
    // ignore unreadable state
  }
  return new Set();
}

function saveCollapsed(collapsed: Set<string>): void {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  } catch {
    // ignore storage failures
  }
}

export function SessionList({
  projects,
  sessions,
  currentId,
  activePath,
  onOpen,
  onNewSession,
  onRename,
  onDelete,
  onExport,
  onArchive,
  onUnarchive,
  onNewProject,
  onSearchSessions,
  onRenameWorkspace,
  onRevealWorkspace,
  onCopyWorkspace,
  onOpenWorkspace,
  onArchiveWorkspace,
  onDeleteWorkspace,
  archivedWorkspaces = [],
  onUnarchiveWorkspace,
  canCreateProject = true,
}: SessionListProps) {
  const t = useT();
  const [collapsed, setCollapsed] = useState<Set<string>>(loadCollapsed);
  const [archivedWorkspacesOpen, setArchivedWorkspacesOpen] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [remote, setRemote] = useState<{
    query: string;
    sessions: SessionInfo[];
  } | null>(null);
  const normalizedActive = normalizeWorkspacePath(activePath);
  const query = search.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(query);

  useEffect(() => {
    if (!query || !onSearchSessions) {
      setRemote(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      onSearchSessions(query)
        .then((result) => {
          if (!cancelled) setRemote({ query, sessions: result });
        })
        .catch(() => {
          if (!cancelled) setRemote(null);
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, onSearchSessions]);

  const usingRemote = Boolean(query) && remote?.query === query;
  const sourceSessions = usingRemote && remote ? remote.sessions : sessions;
  const activeSessions = sourceSessions.filter((session) => !isArchived(session));
  const archivedSessions = sourceSessions.filter(
    (session) =>
      isArchived(session) &&
      (!query || usingRemote || matches(session.title ?? session.sessionId)),
  );

  const groups: SessionGroup[] = projects.map((project) => {
    const projectMatches = query.length > 0 && matches(project.name);
    const path = normalizeWorkspacePath(project.path);
    const projectSessions = activeSessions.filter(
      (session) =>
        normalizeWorkspacePath(session.cwd) === path &&
        (usingRemote ||
          projectMatches ||
          !query ||
          matches(session.title ?? session.sessionId)),
    );
    return {
      key: project.id,
      name: project.name,
      path,
      project,
      sessions: projectSessions,
      visible: !query || projectMatches || projectSessions.length > 0,
    };
  });
  const byPath = new Map<string, SessionGroup>(
    groups.map((group) => [group.path, group]),
  );
  const extra: SessionGroup[] = [];
  for (const session of activeSessions) {
    const path = normalizeWorkspacePath(session.cwd);
    if (byPath.has(path)) continue;
    if (query && !usingRemote && !matches(session.title ?? session.sessionId))
      continue;
    let group = byPath.get(path);
    if (!group) {
      group = {
        key: `path:${path}`,
        name: workspaceName(path),
        path,
        project: null,
        sessions: [],
        visible: true,
      };
      byPath.set(path, group);
      extra.push(group);
    }
    group.sessions.push(session);
  }
  const allGroups = [...groups.filter((group) => group.visible), ...extra];
  const activeGroup =
    allGroups.find((group) => group.path === normalizedActive) ?? allGroups[0];

  function metaLine(session: SessionInfo, time: string) {
    const count = messageCount(session);
    if (!time && count === null) return null;
    return (
      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
        {time}
        {count !== null
          ? `${time ? " · " : ""}${t("{count} 条消息", { count })}`
          : ""}
      </span>
    );
  }

  function toggle(key: string) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      saveCollapsed(next);
      return next;
    });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex gap-2 p-3">
        <button
          type="button"
          onClick={() => {
            if (activeGroup) {
              onNewSession(activeGroup.project ?? createProject(activeGroup.path));
            }
          }}
          disabled={!activeGroup}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
        >
          <MessageSquarePlus className="h-4 w-4" />
          {t("新建会话")}
        </button>
        {canCreateProject ? (
          <button
            type="button"
            onClick={onNewProject}
            className="flex items-center gap-1.5 rounded-md border border-border px-3 py-2 text-sm"
          >
            <FolderPlus className="h-4 w-4 text-muted-foreground" />
            {t("新建工作区")}
          </button>
        ) : null}
      </div>

      <div className="px-3 pb-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("搜索会话")}
            aria-label={t("搜索会话")}
            className="w-full rounded-md border border-input bg-background py-1.5 pl-7 pr-2 text-sm"
          />
        </div>
      </div>

      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {allGroups.length === 0 ? (
          <li className="px-3 py-6 text-center text-xs text-muted-foreground">
            {query ? t("未找到匹配的会话") : t("还没有工作区，点击“新建工作区”开始")}
          </li>
        ) : null}
        {allGroups.map((group) => {
          const isActive = group.path === normalizedActive;
          const isOpen = !collapsed.has(group.key);
          return (
            <li key={group.key} className="mb-2">
              <div
                className={`relative flex items-center rounded-md ${
                  isActive ? "bg-accent/60" : ""
                }`}
              >
                <button
                  type="button"
                  onClick={() => toggle(group.key)}
                  aria-expanded={isOpen}
                  className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5 text-left text-sm font-medium"
                >
                  <ChevronRight
                    className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${
                      isOpen ? "rotate-90" : ""
                    }`}
                  />
                  <Folder className="h-4 w-4 shrink-0 text-amber-500" />
                  <span className="truncate">{group.name}</span>
                  <span className="shrink-0 rounded-full bg-muted px-1.5 text-xs text-muted-foreground">
                    {group.sessions.length}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t("工作区操作 {name}", { name: group.name })}
                  title={t("工作区操作")}
                  onClick={() =>
                    setMenuFor((previous) =>
                      previous === group.key ? null : group.key,
                    )
                  }
                  className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  aria-label={t("在 {name} 新建会话", { name: group.name })}
                  title={t("在此工作区新建会话")}
                  onClick={() =>
                    onNewSession(group.project ?? createProject(group.path))
                  }
                  className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground"
                >
                  <Plus className="h-4 w-4" />
                </button>

                {menuFor === group.key ? (
                  <>
                    <div
                      className="fixed inset-0 z-20"
                      onClick={() => setMenuFor(null)}
                    />
                    <div className="absolute right-0 top-full z-30 mt-1 w-48 rounded-lg border border-border bg-card py-1 text-sm shadow-xl">
                      {group.project && onRenameWorkspace ? (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuFor(null);
                            onRenameWorkspace(group.project as Project);
                          }}
                          className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          {t("重命名")}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => {
                          setMenuFor(null);
                          onRevealWorkspace?.(group.path);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        {t("在文件夹显示")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuFor(null);
                          onCopyWorkspace?.(group.path);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        {t("复制目录")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuFor(null);
                          onOpenWorkspace?.(group.path);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        {t("打开目录")}
                      </button>
                      <div className="my-1 border-t border-border" />
                      <button
                        type="button"
                        onClick={() => {
                          setMenuFor(null);
                          onArchiveWorkspace?.(group.path);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted"
                      >
                        <Archive className="h-3.5 w-3.5" />
                        {t("归档工作区")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuFor(null);
                          onDeleteWorkspace?.(group.path);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-destructive hover:bg-muted"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {t("删除工作区")}
                      </button>
                    </div>
                  </>
                ) : null}
              </div>

              {isOpen ? (
                group.sessions.length === 0 ? (
                  <p className="px-5 py-1 text-xs text-muted-foreground">
                    {t("尚无会话")}
                  </p>
                ) : (
                  <ul className="mt-1">
                    {group.sessions.map((session) => {
                      const title = session.title ?? session.sessionId;
                      const time = formatTime(session.updatedAt);
                      return (
                        <li key={session.sessionId} className="mb-1">
                          <div
                            className={`ml-2 flex items-center rounded-md ${
                              currentId === session.sessionId
                                ? "bg-accent text-accent-foreground"
                                : "hover:bg-muted"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => onOpen(session)}
                              className="flex min-w-0 flex-1 items-center gap-1.5 px-3 py-1.5 text-left text-sm"
                            >
                              <MessageSquare className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                              <span className="min-w-0">
                                <span className="block truncate">{title}</span>
                                {metaLine(session, time)}
                              </span>
                            </button>
                            <span className="flex shrink-0 items-center gap-1 pr-2">
                              <button
                                type="button"
                                aria-label={t("导出 {title}", { title })}
                                title={t("导出为 Markdown")}
                                onClick={() => onExport(session)}
                                className="rounded p-1 text-muted-foreground hover:text-foreground"
                              >
                                <Download className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={t("重命名 {title}", { title })}
                                title={t("重命名")}
                                onClick={() => onRename(session)}
                                className="rounded p-1 text-muted-foreground hover:text-foreground"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={t("归档 {title}", { title })}
                                title={t("归档")}
                                onClick={() => onArchive(session)}
                                className="rounded p-1 text-muted-foreground hover:text-foreground"
                              >
                                <Archive className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={t("删除 {title}", { title })}
                                title={t("删除")}
                                onClick={() => onDelete(session)}
                                className="rounded p-1 text-muted-foreground hover:text-destructive"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </span>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )
              ) : null}
            </li>
          );
        })}
        {archivedSessions.length > 0 ? (
          <li className="mb-2 mt-2 border-t border-border pt-2">
            <button
              type="button"
              onClick={() => setArchivedOpen((previous) => !previous)}
              aria-expanded={archivedOpen}
              className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-sm font-medium"
            >
              <ChevronRight
                className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${
                  archivedOpen ? "rotate-90" : ""
                }`}
              />
              <Archive className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{t("已归档")}</span>
              <span className="shrink-0 rounded-full bg-muted px-1.5 text-xs text-muted-foreground">
                {archivedSessions.length}
              </span>
            </button>
            {archivedOpen ? (
              <ul className="mt-1">
                {archivedSessions.map((session) => {
                  const title = session.title ?? session.sessionId;
                  const time = formatTime(session.updatedAt);
                  return (
                    <li key={session.sessionId} className="mb-1">
                      <div className="ml-2 flex items-center rounded-md hover:bg-muted">
                        <button
                          type="button"
                          onClick={() => onOpen(session)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 px-3 py-1.5 text-left text-sm"
                        >
                          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          <span className="min-w-0">
                            <span className="block truncate">{title}</span>
                            {metaLine(session, time)}
                          </span>
                        </button>
                        <span className="flex shrink-0 items-center gap-1 pr-2">
                          <button
                            type="button"
                            aria-label={t("恢复 {title}", { title })}
                            title={t("恢复")}
                            onClick={() => onUnarchive(session)}
                            className="rounded p-1 text-muted-foreground hover:text-foreground"
                          >
                            <ArchiveRestore className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={t("删除 {title}", { title })}
                            title={t("删除")}
                            onClick={() => onDelete(session)}
                            className="rounded p-1 text-muted-foreground hover:text-destructive"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </li>
        ) : null}
        {archivedWorkspaces.length > 0 ? (
          <li className="mb-2 mt-2 border-t border-border pt-2">
            <button
              type="button"
              onClick={() =>
                setArchivedWorkspacesOpen((previous) => !previous)
              }
              aria-expanded={archivedWorkspacesOpen}
              className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-sm font-medium"
            >
              <ChevronRight
                className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${
                  archivedWorkspacesOpen ? "rotate-90" : ""
                }`}
              />
              <Archive className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{t("已归档工作区")}</span>
              <span className="shrink-0 rounded-full bg-muted px-1.5 text-xs text-muted-foreground">
                {archivedWorkspaces.length}
              </span>
            </button>
            {archivedWorkspacesOpen ? (
              <ul className="mt-1 space-y-1">
                {archivedWorkspaces.map((path) => (
                  <li
                    key={path}
                    className="flex items-center gap-2 rounded-md px-3 py-1 text-sm"
                  >
                    <span className="min-w-0 flex-1" title={path}>
                      <span className="block truncate">
                        {workspaceName(path)}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {path}
                      </span>
                    </span>
                    <button
                      type="button"
                      aria-label={t("恢复工作区 {name}", {
                        name: workspaceName(path),
                      })}
                      title={t("恢复工作区")}
                      onClick={() => onUnarchiveWorkspace?.(path)}
                      className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground"
                    >
                      <ArchiveRestore className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ) : null}
      </ul>
    </div>
  );
}
