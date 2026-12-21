import { useEffect, useState } from "react";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileCode,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Save,
  Search,
  ShieldCheck,
  Star,
  Trash2,
} from "lucide-react";
import { createProject, type Project } from "../projects";
import { useCapability } from "../backendCapabilities";
import { scopedSessionKey } from "../sessionKeys";
import { createVersionedStorage } from "../settings/schema";
import { useT } from "../i18n";
import { normalizeWorkspacePath, workspaceName } from "../workspace";
import { isArchived } from "../sessionArchive";
import { effectiveBindings } from "../shortcuts/conflicts";
import { DEFAULT_SHORTCUT_COMMANDS } from "../shortcuts/defaults";
import { ariaBinding, labeledBindingHint } from "../shortcuts/format";
import { useShortcutBindings } from "../shortcuts/store";
import type { AttentionKind } from "../state/attention";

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
  onExportHtml: (session: SessionInfo) => void;
  onExportHtmlAs: (session: SessionInfo) => void;
  onArchive: (session: SessionInfo) => void;
  onNewProject: () => void;
  onSearchSessions?: (query: string) => Promise<SessionInfo[]>;
  onRenameWorkspace?: (project: Project) => void;
  onRevealWorkspace?: (path: string) => void;
  onCopyWorkspace?: (path: string) => void;
  onOpenWorkspace?: (path: string) => void;
  onArchiveWorkspace?: (path: string) => void;
  onDeleteWorkspace?: (path: string) => void;
  archivedWorkspaces?: string[];
  onManageArchives?: () => void;
  workspaces?: Array<{ name: string; path: string }>;
  onMoveSession?: (sessionId: string, path: string) => void;
  streamingId?: string | null;
  runningIds?: string[];
  attentionBySession?: Record<string, AttentionKind[]>;
  backendId?: string;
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

function messageCount(session: SessionInfo): number | null {
  const value = session._meta?.messageCount;
  return typeof value === "number" ? value : null;
}

const COLLAPSED_KEY = "zoder.collapsedProjects";
const PINNED_KEY = "zoder.pinnedSessions";

const WORKSPACE_MENU_WIDTH = 192;
const WORKSPACE_MENU_HEIGHT = 260;
const SESSION_MENU_WIDTH = 208;
const SESSION_MENU_HEIGHT = 420;
const HOVER_CARD_WIDTH = 256;
const HOVER_CARD_HEIGHT = 140;

function clampToViewport(
  x: number,
  y: number,
  width: number,
  height: number,
): { left: number; top: number } {
  return {
    left: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
    top: Math.max(8, Math.min(y, window.innerHeight - height - 8)),
  };
}

function parseIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

const pinnedStorage = createVersionedStorage({
  key: PINNED_KEY,
  version: 1,
  empty: () => [],
  parse: parseIds,
});

const collapsedStorage = createVersionedStorage({
  key: COLLAPSED_KEY,
  version: 1,
  empty: () => [],
  parse: parseIds,
});

function loadPinned(): Set<string> {
  return new Set(pinnedStorage.load());
}

function savePinned(pinned: Set<string>): void {
  pinnedStorage.save([...pinned]);
}

function relativeTime(
  value: string | null | undefined,
  t: (text: string, params?: Record<string, string | number>) => string,
): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return t("刚刚");
  if (minutes < 60) return t("{count} 分钟前", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("{count} 小时前", { count: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return t("{count} 天前", { count: days });
  return date.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
}

function loadCollapsed(): Set<string> {
  return new Set(collapsedStorage.load());
}

function saveCollapsed(collapsed: Set<string>): void {
  collapsedStorage.save([...collapsed]);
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
  onExportHtml,
  onExportHtmlAs,
  onArchive,
  onNewProject,
  onSearchSessions,
  onRenameWorkspace,
  onRevealWorkspace,
  onCopyWorkspace,
  onOpenWorkspace,
  onArchiveWorkspace,
  onDeleteWorkspace,
  archivedWorkspaces = [],
  onManageArchives,
  workspaces = [],
  onMoveSession,
  streamingId = null,
  runningIds = [],
  attentionBySession = {},
  backendId,
  canCreateProject = true,
}: SessionListProps) {
  const t = useT();
  const sessionOpsOff = useCapability("sessionOps") === "off";
  const shortcutBindings = useShortcutBindings();
  const [collapsed, setCollapsed] = useState<Set<string>>(loadCollapsed);
  const [menuFor, setMenuFor] = useState<{
    group: SessionGroup;
    left: number;
    top: number;
  } | null>(null);
  const [sessionMenu, setSessionMenu] = useState<{
    session: SessionInfo;
    left: number;
    top: number;
  } | null>(null);
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const [pinned, setPinned] = useState<Set<string>>(loadPinned);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    session: SessionInfo;
    top: number;
    left: number;
  } | null>(null);

  /** Title and `aria-keyshortcuts` for a control that triggers `commandId` (FR-008). */
  function shortcutHint(
    commandId: string,
    label: string,
    accessibleLabel: string = label,
  ) {
    const meta = DEFAULT_SHORTCUT_COMMANDS.find(
      (command) => command.id === commandId,
    );
    const bindings = meta ? effectiveBindings(meta, shortcutBindings) : [];
    return {
      title: labeledBindingHint(label, bindings, t("未绑定")),
      "aria-label": labeledBindingHint(
        accessibleLabel,
        bindings,
        t("未绑定"),
      ),
      // Hyphenated on purpose: React drops the camelCase aria-* keys it does not map.
      "aria-keyshortcuts":
        bindings.length > 0 ? bindings.map(ariaBinding).join(" ") : undefined,
    };
  }

  const pinKey = (id: string) => scopedSessionKey(id, backendId);

  function togglePin(id: string) {
    const key = pinKey(id);
    setPinned((previous) => {
      const next = new Set(previous);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      savePinned(next);
      return next;
    });
  }

  async function copySessionId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      setCopiedId(id);
      window.setTimeout(
        () => setCopiedId((current) => (current === id ? null : current)),
        1500,
      );
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  function sessionStatus(sessionId: string): {
    tone: string;
    label: string;
  } {
    const kinds = attentionBySession[sessionId] ?? [];
    if (kinds.includes("permission")) {
      return { tone: "bg-amber-500", label: t("等待审批") };
    }
    if (kinds.includes("elicitation")) {
      return { tone: "bg-sky-500", label: t("等待输入") };
    }
    if (sessionId === streamingId || runningIds.includes(sessionId)) {
      return { tone: "bg-sky-500", label: t("生成中") };
    }
    if (kinds.includes("error")) {
      return { tone: "bg-destructive", label: t("出错") };
    }
    if (kinds.includes("done")) {
      return { tone: "bg-emerald-500", label: t("已完成") };
    }
    return { tone: "bg-muted-foreground/50", label: t("空闲") };
  }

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
  const archivedCount = sourceSessions.filter(isArchived).length;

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
  const menuGroup = menuFor?.group ?? null;
  const menuSession = sessionMenu?.session ?? null;
  const menuSessionPinned = menuSession
    ? pinned.has(pinKey(menuSession.sessionId))
    : false;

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
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-2 px-3 pb-2 pt-3 @min-[270px]:flex-row">
        <button
          type="button"
          onClick={() => {
            if (activeGroup) {
              onNewSession(activeGroup.project ?? createProject(activeGroup.path));
            }
          }}
          disabled={!activeGroup}
          {...shortcutHint("session.new", t("新建会话"))}
          className="flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-primary-surface px-3 py-2 text-sm font-medium text-primary-surface-foreground shadow-sm transition-colors hover:bg-[var(--primary-surface-hover)] disabled:opacity-50"
        >
          <MessageSquarePlus className="h-4 w-4" />
          {t("新建会话")}
        </button>
        {canCreateProject ? (
          <button
            type="button"
            onClick={onNewProject}
            className="flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-sidebar-border bg-card/60 px-3 py-2 text-sm transition-colors hover:bg-card"
          >
            <FolderPlus className="h-4 w-4 shrink-0 text-muted-foreground" />
            {t("新建工作区")}
          </button>
        ) : null}
      </div>

      <div className="px-3 pb-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("搜索会话")}
            aria-label={t("搜索会话")}
            className="w-full rounded-lg border border-sidebar-border bg-card/60 py-1.5 pl-8 pr-2 text-sm outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-primary/40 focus:bg-card focus:ring-2 focus:ring-primary/15"
          />
        </div>
      </div>

      <ul className="app-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-3">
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
                className={`relative flex items-center rounded-lg ${
                  isActive ? "bg-sidebar-accent/70" : "hover:bg-sidebar-accent/40"
                }`}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenuFor({
                    group,
                    ...clampToViewport(
                      event.clientX,
                      event.clientY,
                      WORKSPACE_MENU_WIDTH,
                      WORKSPACE_MENU_HEIGHT,
                    ),
                  });
                }}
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
                  onClick={(event) => {
                    if (menuFor?.group.key === group.key) {
                      setMenuFor(null);
                      return;
                    }
                    const rect = event.currentTarget.getBoundingClientRect();
                    setMenuFor({
                      group,
                      ...clampToViewport(
                        rect.right - WORKSPACE_MENU_WIDTH,
                        rect.bottom + 4,
                        WORKSPACE_MENU_WIDTH,
                        WORKSPACE_MENU_HEIGHT,
                      ),
                    });
                  }}
                  className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  {...shortcutHint(
                    "session.new",
                    t("在此工作区新建会话"),
                    t("在 {name} 新建会话", { name: group.name }),
                  )}
                  onClick={() =>
                    onNewSession(group.project ?? createProject(group.path))
                  }
                  className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>

              {isOpen ? (
                group.sessions.length === 0 ? (
                  <p className="px-5 py-1 text-xs text-muted-foreground">
                    {t("尚无会话")}
                  </p>
                ) : (
                  <ul className="mt-1">
                    {[...group.sessions]
                      .sort(
                        (a, b) =>
                          Number(pinned.has(pinKey(b.sessionId))) -
                          Number(pinned.has(pinKey(a.sessionId))),
                      )
                      .map((session) => {
                      const title = session.title ?? session.sessionId;
                      const time = relativeTime(session.updatedAt, t);
                      const isPinned = pinned.has(pinKey(session.sessionId));
                      const kinds = attentionBySession[session.sessionId] ?? [];
                      const status = sessionStatus(session.sessionId);
                      return (
                        <li key={session.sessionId} className="mb-1">
                          <div
                            className={`group relative ml-2 flex items-center rounded-lg ${
                              currentId === session.sessionId
                                ? "app-selected-row"
                                : "hover:bg-sidebar-accent/60"
                            }`}
                            onMouseEnter={(event) => {
                              const rect =
                                event.currentTarget.getBoundingClientRect();
                              setHoverInfo({
                                session,
                                ...clampToViewport(
                                  rect.right + 8,
                                  rect.top,
                                  HOVER_CARD_WIDTH,
                                  HOVER_CARD_HEIGHT,
                                ),
                              });
                            }}
                            onMouseLeave={() => setHoverInfo(null)}
                            onContextMenu={(event) => {
                              event.preventDefault();
                              setHoverInfo(null);
                              setMoveMenuOpen(false);
                              setSessionMenu({
                                session,
                                ...clampToViewport(
                                  event.clientX,
                                  event.clientY,
                                  SESSION_MENU_WIDTH,
                                  SESSION_MENU_HEIGHT,
                                ),
                              });
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => onOpen(session)}
                              aria-label={`${title}，${status.label}`}
                              className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-sm transition-[padding] group-hover:pr-16"
                            >
                              {kinds.includes("permission") ? (
                                <ShieldCheck
                                  aria-label={t("等待审批")}
                                  className="h-3.5 w-3.5 shrink-0 text-amber-500"
                                />
                              ) : kinds.includes("elicitation") ? (
                                <MessageSquare
                                  aria-label={t("等待输入")}
                                  className="h-3.5 w-3.5 shrink-0 text-primary"
                                />
                              ) : runningIds.includes(session.sessionId) ? (
                                <Loader2
                                  aria-label={t("生成中")}
                                  className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-500"
                                />
                              ) : kinds.includes("error") ? (
                                <AlertTriangle
                                  aria-label={t("出错")}
                                  className="h-3.5 w-3.5 shrink-0 text-destructive"
                                />
                              ) : kinds.includes("done") ? (
                                <CheckCircle2
                                  aria-label={t("已完成")}
                                  className="h-3.5 w-3.5 shrink-0 text-emerald-500"
                                />
                              ) : (
                                <MessageSquare className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                              )}
                              <span className="min-w-0 flex-1 truncate">
                                {title}
                              </span>
                              {copiedId === session.sessionId ? (
                                <span className="shrink-0 text-xs text-emerald-600 dark:text-emerald-400">
                                  {t("已复制")}
                                </span>
                              ) : null}
                              {isPinned ? (
                                <Star
                                  className="h-3 w-3 shrink-0 text-amber-500 transition-opacity group-hover:opacity-0"
                                  fill="currentColor"
                                />
                              ) : null}
                              <span className="shrink-0 text-xs text-muted-foreground transition-opacity group-hover:opacity-0">
                                {time}
                              </span>
                            </button>
                            <span className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                              <button
                                type="button"
                                aria-label={t("会话操作 {title}", { title })}
                                title={t("会话操作")}
                                onClick={(event) => {
                                  setHoverInfo(null);
                                  setMoveMenuOpen(false);
                                  if (
                                    sessionMenu?.session.sessionId ===
                                    session.sessionId
                                  ) {
                                    setSessionMenu(null);
                                    return;
                                  }
                                  const rect =
                                    event.currentTarget.getBoundingClientRect();
                                  setSessionMenu({
                                    session,
                                    ...clampToViewport(
                                      rect.right - SESSION_MENU_WIDTH,
                                      rect.bottom + 4,
                                      SESSION_MENU_WIDTH,
                                      SESSION_MENU_HEIGHT,
                                    ),
                                  });
                                }}
                                className="rounded p-1 text-muted-foreground hover:text-foreground"
                              >
                                <MoreHorizontal className="h-3.5 w-3.5" />
                              </button>
                              {sessionOpsOff ? null : (
                                <button
                                  type="button"
                                  aria-label={t("归档 {title}", { title })}
                                  title={t("归档会话")}
                                  onClick={() => onArchive(session)}
                                  className="rounded p-1 text-muted-foreground hover:text-foreground"
                                >
                                  <Archive className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                aria-label={
                                  isPinned
                                    ? t("取消置顶 {title}", { title })
                                    : t("置顶 {title}", { title })
                                }
                                title={isPinned ? t("取消置顶") : t("置顶会话")}
                                onClick={() => togglePin(session.sessionId)}
                                className={`rounded p-1 hover:text-foreground ${
                                  isPinned
                                    ? "text-amber-500"
                                    : "text-muted-foreground"
                                }`}
                              >
                                <Pin className="h-3.5 w-3.5" />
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
        {onManageArchives &&
        !sessionOpsOff &&
        (archivedCount > 0 || archivedWorkspaces.length > 0) ? (
          <li className="mb-2 mt-2 border-t border-border pt-2">
            <button
              type="button"
              onClick={onManageArchives}
              className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-sm font-medium hover:bg-accent"
            >
              <Archive className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{t("已归档")}</span>
              <span className="shrink-0 rounded-full bg-muted px-1.5 text-xs text-muted-foreground">
                {archivedCount + archivedWorkspaces.length}
              </span>
              <ChevronRight className="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </button>
          </li>
        ) : null}
      </ul>
      {menuFor || sessionMenu ? (
        <div
          className="fixed inset-0 z-20"
          onClick={() => {
            setMenuFor(null);
            setSessionMenu(null);
            setMoveMenuOpen(false);
          }}
        />
      ) : null}
      {menuGroup && menuFor ? (
        <div
          className="app-popover fixed z-30 rounded-lg py-1 text-sm"
          style={{
            left: menuFor.left,
            top: menuFor.top,
            width: WORKSPACE_MENU_WIDTH,
          }}
        >
          {menuGroup.project && onRenameWorkspace ? (
            <button
              type="button"
              onClick={() => {
                setMenuFor(null);
                onRenameWorkspace(menuGroup.project as Project);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
            >
              <Pencil className="h-3.5 w-3.5" />
              {t("重命名")}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setMenuFor(null);
              onRevealWorkspace?.(menuGroup.path);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            {t("在文件夹显示")}
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuFor(null);
              onCopyWorkspace?.(menuGroup.path);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
          >
            <Copy className="h-3.5 w-3.5" />
            {t("复制目录")}
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuFor(null);
              onOpenWorkspace?.(menuGroup.path);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            {t("打开目录")}
          </button>
          <div className="my-1 border-t border-border" />
          <button
            type="button"
            onClick={() => {
              setMenuFor(null);
              onArchiveWorkspace?.(menuGroup.path);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
          >
            <Archive className="h-3.5 w-3.5" />
            {t("归档工作区")}
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuFor(null);
              onDeleteWorkspace?.(menuGroup.path);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-destructive hover:bg-accent"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t("删除工作区")}
          </button>
        </div>
      ) : null}
      {sessionMenu ? (
        <div
          data-testid="session-menu"
          className="app-popover fixed z-30 rounded-lg py-1 text-sm"
          style={{
            left: sessionMenu.left,
            top: sessionMenu.top,
            width: SESSION_MENU_WIDTH,
          }}
        >
          <button
            type="button"
            onClick={() => {
              setSessionMenu(null);
              togglePin(sessionMenu.session.sessionId);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
          >
            <Pin className="h-3.5 w-3.5" />
            {menuSessionPinned ? t("取消置顶") : t("置顶会话")}
          </button>
          {sessionOpsOff ? null : (
            <button
              type="button"
              onClick={() => {
                setSessionMenu(null);
                onRename(sessionMenu.session);
              }}
              {...shortcutHint("session.rename", t("重命名"))}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
            >
              <Pencil className="h-3.5 w-3.5" />
              {t("重命名")}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setSessionMenu(null);
              void copySessionId(sessionMenu.session.sessionId);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
          >
            <Copy className="h-3.5 w-3.5" />
            {t("复制 Session ID")}
          </button>
          {sessionOpsOff ? null : (
            <button
              type="button"
              onClick={() => {
                setSessionMenu(null);
                onExport(sessionMenu.session);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
            >
              <Download className="h-3.5 w-3.5" />
              {t("导出 Markdown")}
            </button>
          )}
          {/* HTML exports render the loaded session locally, so they work on
              every backend; only the Markdown export is a goose extension. */}
          <button
            type="button"
            onClick={() => {
              setSessionMenu(null);
              onExportHtml(sessionMenu.session);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
          >
            <FileCode className="h-3.5 w-3.5" />
            {t("导出 HTML")}
          </button>
          <button
            type="button"
            onClick={() => {
              setSessionMenu(null);
              onExportHtmlAs(sessionMenu.session);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
          >
            <Save className="h-3.5 w-3.5" />
            {t("导出为 HTML 到…")}
          </button>
          {sessionOpsOff ? null : (
            <>
              <button
                type="button"
                onClick={() => setMoveMenuOpen((open) => !open)}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span className="flex-1">{t("移动到工作区")}</span>
                <ChevronRight className="h-3 w-3 text-muted-foreground" />
              </button>
              {moveMenuOpen ? (
                <div className="ml-6 border-l border-border pl-1">
                  {workspaces.filter(
                    (workspace) =>
                      normalizeWorkspacePath(workspace.path) !==
                      normalizeWorkspacePath(sessionMenu.session.cwd),
                  ).length === 0 ? (
                    <p className="px-3 py-1 text-xs text-muted-foreground">
                      {t("没有其他工作区")}
                    </p>
                  ) : (
                    workspaces
                      .filter(
                        (workspace) =>
                          normalizeWorkspacePath(workspace.path) !==
                          normalizeWorkspacePath(sessionMenu.session.cwd),
                      )
                      .map((workspace) => (
                        <button
                          key={workspace.path}
                          type="button"
                          onClick={() => {
                            setSessionMenu(null);
                            setMoveMenuOpen(false);
                            onMoveSession?.(
                              sessionMenu.session.sessionId,
                              workspace.path,
                            );
                          }}
                          className="flex w-full items-center gap-2 px-3 py-1 text-left text-xs hover:bg-accent"
                        >
                          {workspace.name}
                        </button>
                      ))
                  )}
                </div>
              ) : null}
            </>
          )}
          <div className="my-1 border-t border-border" />
          {sessionOpsOff ? null : (
            <button
              type="button"
              onClick={() => {
                setSessionMenu(null);
                onArchive(sessionMenu.session);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
            >
              <Archive className="h-3.5 w-3.5" />
              {t("归档会话")}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setSessionMenu(null);
              onDelete(sessionMenu.session);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-destructive hover:bg-accent"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t("删除会话")}
          </button>
        </div>
      ) : null}
      {hoverInfo ? (
        <div
          className="app-popover pointer-events-none fixed z-40 w-64 rounded-xl p-3 text-sm"
          style={{ top: hoverInfo.top, left: hoverInfo.left }}
        >
          <p className="truncate font-medium">
            {hoverInfo.session.title ?? hoverInfo.session.sessionId}
          </p>
          <p className="mt-1 break-all text-xs text-muted-foreground">
            {hoverInfo.session.cwd}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {relativeTime(hoverInfo.session.updatedAt, t)}
            {messageCount(hoverInfo.session) !== null
              ? ` · ${t("{count} 条消息", {
                  count: messageCount(hoverInfo.session) as number,
                })}`
              : ""}
          </p>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                sessionStatus(hoverInfo.session.sessionId).tone
              }`}
            />
            {sessionStatus(hoverInfo.session.sessionId).label}
          </p>
        </div>
      ) : null}
    </div>
  );
}
