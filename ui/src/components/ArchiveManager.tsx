import { useEffect, useMemo, useRef, useState } from "react";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import {
  Archive,
  ArchiveRestore,
  MessageSquare,
  Search,
  X,
} from "lucide-react";
import { useT } from "../i18n";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";
import { useCapability } from "../backendCapabilities";
import { projectForPath, type Project } from "../projects";
import { useAppStore } from "../state/store";
import { formatSessionTime, isArchived } from "../sessionArchive";
import { canonicalWorkspaceKey, workspaceName } from "../workspace";
import { UnsupportedNotice } from "./UnsupportedNotice";

export interface ArchiveManagerProps {
  open: boolean;
  onClose: () => void;
  sessions: SessionInfo[];
  projects: Project[];
  archivedWorkspaces: string[];
  onOpenSession: (session: SessionInfo) => void;
  onUnarchiveSession: (session: SessionInfo) => void;
  onDeleteSession: (session: SessionInfo) => void;
  onUnarchiveWorkspace: (path: string) => void;
}

interface WorkspaceRow {
  key: string;
  path: string;
  name: string;
  count: number;
}

export function ArchiveManager({
  open,
  onClose,
  sessions,
  projects,
  archivedWorkspaces,
  onOpenSession,
  onUnarchiveSession,
  onDeleteSession,
  onUnarchiveWorkspace,
}: ArchiveManagerProps) {
  const t = useT();
  // Keys must be built and looked up under the same scope, or an archived remote
  // workspace silently stops matching its own sessions after a scope switch.
  const workspaceScope = useAppStore((state) => state.workspaceScope);
  const sessionOpsOff = useCapability("sessionOps") === "off";
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useShortcutScope("dialog", {
    onEscape: onClose,
    isEnabled: () => open,
  });

  useEffect(() => {
    if (!open) return;
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setQuery("");
    searchRef.current?.focus();
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      opener?.focus?.();
    };
  }, [open]);

  const archivedSessions = useMemo(
    () =>
      sessions
        .filter(isArchived)
        .sort((a, b) =>
          (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
        ),
    [sessions],
  );

  const workspaceRows = useMemo<WorkspaceRow[]>(() => {
    const unique = new Map<string, string>();
    for (const path of archivedWorkspaces) {
      const key = canonicalWorkspaceKey(path, workspaceScope);
      if (!unique.has(key)) unique.set(key, path);
    }
    return [...unique.entries()].map(([key, path]) => ({
      key,
      path,
      name: workspaceName(path),
      count: sessions.filter(
        (session) =>
          canonicalWorkspaceKey(session.cwd, workspaceScope) === key,
      ).length,
    }));
  }, [archivedWorkspaces, sessions, workspaceScope]);

  const archivedWorkspaceKeys = useMemo(
    () => new Set(workspaceRows.map((row) => row.key)),
    [workspaceRows],
  );

  if (!open) return null;

  const needle = query.trim().toLowerCase();
  const matches = (value: string) =>
    needle.length === 0 || value.toLowerCase().includes(needle);
  const visibleSessions = archivedSessions.filter((session) =>
    matches(
      `${session.title ?? session.sessionId} ${workspaceName(session.cwd)}`,
    ),
  );
  const visibleWorkspaces = workspaceRows.filter((row) =>
    matches(`${row.name} ${row.path}`),
  );
  const nothingMatches =
    needle.length > 0 &&
    visibleSessions.length === 0 &&
    visibleWorkspaces.length === 0;

  return (
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="archive-manager-title"
        className="app-dialog flex max-h-[80vh] w-full max-w-2xl flex-col rounded-2xl p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="archive-manager-title" className="text-lg font-semibold">
            {t("归档管理")}
          </h2>
          <button
            type="button"
            aria-label={t("关闭")}
            title={t("关闭")}
            onClick={onClose}
            className="rounded p-1 text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {sessionOpsOff ? (
          <div className="mt-4">
            <UnsupportedNotice capability="sessionOps" />
          </div>
        ) : null}

        <div className="relative mt-4">
          <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
          <input
            ref={searchRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("搜索归档…")}
            className="w-full rounded-md border border-input bg-background py-2 pl-8 pr-3 text-sm"
          />
        </div>

        <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
          {nothingMatches ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t("未找到匹配的归档")}
            </p>
          ) : (
            <div className="space-y-6">
              <section>
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                  <MessageSquare className="h-4 w-4" />
                  {t("会话")}
                  <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">
                    {visibleSessions.length}
                  </span>
                </h3>
                {visibleSessions.length === 0 ? (
                  <p className="mt-2 text-sm text-muted-foreground">
                    {needle ? t("未找到匹配的归档") : t("暂无归档会话")}
                  </p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {visibleSessions.map((session) => {
                      const title = session.title ?? session.sessionId;
                      const workspaceArchived = archivedWorkspaceKeys.has(
                        canonicalWorkspaceKey(session.cwd, workspaceScope),
                      );
                      const workspace =
                        projectForPath(projects, session.cwd, workspaceScope)
                          ?.name ??
                        workspaceName(session.cwd);
                      return (
                        <li
                          key={session.sessionId}
                          className="flex items-start gap-2 rounded-md border border-border p-3"
                        >
                          <MessageSquare className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">
                              {title}
                            </p>
                            <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              <span className="truncate">{workspace}</span>
                              <span>
                                {formatSessionTime(session.updatedAt)}
                              </span>
                              {workspaceArchived ? (
                                <span className="rounded-full bg-muted px-1.5 py-0.5">
                                  {t("所在工作区已归档")}
                                </span>
                              ) : null}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1 text-xs">
                            <button
                              type="button"
                              aria-label={t("打开 {title}", { title })}
                              title={t("打开")}
                              onClick={() => {
                                onOpenSession(session);
                                onClose();
                              }}
                              className="rounded border border-border px-2 py-1 hover:bg-accent"
                            >
                              {t("打开")}
                            </button>
                            {sessionOpsOff ? null : (
                              <button
                                type="button"
                                aria-label={t("恢复 {title}", { title })}
                                title={
                                  workspaceArchived
                                    ? t("恢复工作区后此会话才会重新出现")
                                    : t("恢复")
                                }
                                disabled={workspaceArchived}
                                onClick={() => onUnarchiveSession(session)}
                                className="rounded border border-border px-2 py-1 hover:bg-accent disabled:opacity-50"
                              >
                                {t("恢复")}
                              </button>
                            )}
                            <button
                              type="button"
                              aria-label={t("删除 {title}", { title })}
                              title={t("删除")}
                              onClick={() => onDeleteSession(session)}
                              className="rounded border border-border px-2 py-1 text-destructive hover:bg-accent"
                            >
                              {t("删除")}
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section>
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                  <Archive className="h-4 w-4" />
                  {t("工作区")}
                  <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">
                    {visibleWorkspaces.length}
                  </span>
                </h3>
                {visibleWorkspaces.length === 0 ? (
                  <p className="mt-2 text-sm text-muted-foreground">
                    {needle ? t("未找到匹配的归档") : t("暂无归档工作区")}
                  </p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {visibleWorkspaces.map((row) => (
                      <li
                        key={row.key}
                        className="flex items-start gap-2 rounded-md border border-border p-3"
                      >
                        <Archive className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">
                            {row.name}
                          </p>
                          <p
                            className="truncate text-xs text-muted-foreground"
                            title={row.path}
                          >
                            {row.path}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {t("名下 {count} 个会话", { count: row.count })}
                          </p>
                        </div>
                        <button
                          type="button"
                          aria-label={t("恢复工作区 {name}", {
                            name: row.name,
                          })}
                          title={t("恢复工作区")}
                          onClick={() => onUnarchiveWorkspace(row.path)}
                          className="flex shrink-0 items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-accent"
                        >
                          <ArchiveRestore className="h-3.5 w-3.5" />
                          {t("恢复")}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
