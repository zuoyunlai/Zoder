import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { GitBranch, RefreshCw } from "lucide-react";
import { REMOTE_UNAVAILABLE_TEXT, useT } from "../i18n";
import { getPlatformCapabilities } from "../platform/policy";
import { logError } from "../log";
import { useAppStore } from "../state/store";

interface GitFileStatus {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  untracked: boolean;
  conflicted: boolean;
}

interface GitStatus {
  branch: string;
  files: GitFileStatus[];
  truncated: boolean;
}

interface GitCommit {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
}

export function GitPanel({ workspace }: { workspace: string }) {
  const t = useT();
  const workspaceScope = useAppStore((state) => state.workspaceScope);
  const isRemote = workspaceScope === "remote";
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [log, setLog] = useState<GitCommit[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [staged, setStaged] = useState(false);
  const [diff, setDiff] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!workspace || !getPlatformCapabilities().desktop) return;
    // The panel renders an empty state under a remote scope, but this effect-based
    // fetch is not gated by it, so a remount (or any caller that mounts the panel
    // outside the dock) still fired two commands the Rust side refuses (F-15).
    if (isRemote) return;
    setLoading(true);
    setError(null);
    try {
      const [nextStatus, nextLog] = await Promise.all([
        invoke<GitStatus>("workspace_git_status", { workspace }),
        invoke<GitCommit[]>("workspace_git_log", { workspace, limit: 30 }),
      ]);
      setStatus(nextStatus);
      setLog(nextLog);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      logError("git-panel", cause);
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [workspace, isRemote]);

  useEffect(() => {
    setSelected(null);
    setDiff(null);
    void refresh();
  }, [refresh]);

  async function openDiff(path: string, isStaged: boolean) {
    setSelected(path);
    setStaged(isStaged);
    setDiff(null);
    try {
      const output = await invoke<string>("workspace_git_diff", {
        workspace,
        path,
        staged: isStaged,
      });
      setDiff(output);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  const files = status?.files ?? [];
  const groups = [
    {
      key: "conflicted",
      label: t("冲突"),
      items: files.filter((file) => file.conflicted),
      staged: false,
    },
    {
      key: "staged",
      label: t("已暂存"),
      items: files.filter(
        (file) => !file.conflicted && !file.untracked && file.indexStatus !== " ",
      ),
      staged: true,
    },
    {
      key: "unstaged",
      label: t("未暂存"),
      items: files.filter(
        (file) =>
          !file.conflicted && !file.untracked && file.worktreeStatus !== " ",
      ),
      staged: false,
    },
    {
      key: "untracked",
      label: t("未跟踪"),
      items: files.filter((file) => file.untracked),
      staged: false,
    },
  ].filter((group) => group.items.length > 0);

  if (!getPlatformCapabilities().desktop) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <p role="status" className="text-sm text-muted-foreground">
          {t("Git 面板仅在桌面端可用")}
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {isRemote ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <p role="status" className="text-sm text-muted-foreground">
            {t(REMOTE_UNAVAILABLE_TEXT)}
          </p>
        </div>
      ) : (
      <>
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <GitBranch className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium">
          {status?.branch || "—"}
        </span>
        <span className="text-[11px] text-muted-foreground">
          {t("{count} 个变更", { count: files.length })}
        </span>
        <button
          type="button"
          aria-label={t("刷新")}
          title={t("刷新")}
          onClick={() => void refresh()}
          disabled={loading}
          className="rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>

      {error ? (
        <p role="alert" className="px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <div className="app-scroll min-h-0 flex-1 overflow-y-auto text-xs">
        {groups.length === 0 && !loading ? (
          <p className="p-3 text-muted-foreground">{t("工作区没有未提交的变更。")}</p>
        ) : null}
        {groups.map((group) => (
          <section key={group.key} className="border-b border-border/70 py-1">
            <h3 className="px-3 py-1 text-[11px] font-medium text-muted-foreground">
              {group.label} ({group.items.length})
            </h3>
            {group.items.map((file) => (
              <div key={`${group.key}-${file.path}`}>
                <button
                  type="button"
                  onClick={() => void openDiff(file.path, group.staged)}
                  className={`flex w-full items-center gap-2 px-3 py-1 text-left hover:bg-accent ${
                    selected === file.path && staged === group.staged
                      ? "bg-muted"
                      : ""
                  }`}
                >
                  <span className="w-6 shrink-0 font-mono text-[10px] text-muted-foreground">
                    {file.indexStatus}
                    {file.worktreeStatus}
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    {file.path}
                  </span>

                </button>
                {selected === file.path && staged === group.staged ? (
                  <pre className="max-h-64 overflow-auto border-y border-border bg-background p-2 font-mono text-[11px]">
                    {diff === null
                      ? t("读取中…")
                      : diff
                          .split("\n")
                          .map((line, index) => (
                            <span
                              key={index}
                              className={
                                line.startsWith("+")
                                  ? "block text-emerald-600 dark:text-emerald-400"
                                  : line.startsWith("-")
                                    ? "block text-destructive"
                                    : line.startsWith("@@")
                                      ? "block text-sky-600 dark:text-sky-400"
                                      : "block"
                              }
                            >
                              {line || " "}
                            </span>
                          ))}
                  </pre>
                ) : null}
              </div>
            ))}
          </section>
        ))}

        {log.length > 0 ? (
          <section className="py-1">
            <h3 className="px-3 py-1 text-[11px] font-medium text-muted-foreground">
              {t("最近提交")}
            </h3>
            {log.map((commit) => (
              <div
                key={commit.hash}
                className="flex items-baseline gap-2 px-3 py-1 text-[11px]"
                title={`${commit.author} · ${commit.date}`}
              >
                <span className="shrink-0 font-mono text-muted-foreground">
                  {commit.shortHash}
                </span>
                <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
              </div>
            ))}
          </section>
        ) : null}
      </div>
      </>
      )}
    </div>
  );
}
