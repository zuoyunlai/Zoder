import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Copy, Folder, FolderOpen, GitBranch, Plus } from "lucide-react";
import { REMOTE_UNAVAILABLE_TEXT, useT } from "../i18n";
import { useAppStore } from "../state/store";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";

export interface WorkspaceChipProps {
  workspace: string;
  recent: string[];
  onSelect: (path: string) => void | Promise<void>;
  onError?: (message: string) => void;
}

function pathName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function pathParent(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(
    trimmed.lastIndexOf("\\"),
    trimmed.lastIndexOf("/"),
  );
  if (index < 0) return "";
  const parent = trimmed.slice(0, index);
  if (/^[A-Za-z]:$/.test(parent)) return parent;
  return parent || "";
}

export function WorkspaceChip({
  workspace,
  recent,
  onSelect,
  onError,
}: WorkspaceChipProps) {
  const t = useT();
  const isRemote = useAppStore((state) => state.workspaceScope) === "remote";
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pathInput, setPathInput] = useState("");
  const [worktrees, setWorktrees] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  async function copyPath(path: string) {
    try {
      await navigator.clipboard.writeText(path);
      setCopiedPath(path);
      window.setTimeout(() => setCopiedPath(null), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  // Escape closes the popover through the dispatcher; the outside-click effect below
  // keeps only one popover open, so the dialog layer stays unambiguous (R27).
  useShortcutScope("dialog", {
    onEscape: () => setOpen(false),
    isEnabled: () => open,
  });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPathInput("");
    setError(null);
    void invoke<string[]>("workspace_git_worktrees", { workspace })
      .then((paths) => {
        if (!cancelled) setWorktrees(paths);
      })
      .catch(() => {
        if (!cancelled) setWorktrees([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, workspace]);

  async function switchTo(path: string) {
    setOpen(false);
    try {
      await onSelect(path);
    } catch (selectError) {
      const message =
        selectError instanceof Error ? selectError.message : String(selectError);
      setError(message);
      onError?.(message);
      setOpen(true);
    }
  }

  async function applyPath() {
    const value = pathInput.trim();
    if (!value) return;
    setBusy(true);
    setError(null);
    try {
      const canonical = await invoke<string>("validate_workspace", {
        path: value,
      });
      await switchTo(canonical);
    } catch (inputError) {
      setError(
        inputError instanceof Error ? inputError.message : String(inputError),
      );
    } finally {
      setBusy(false);
    }
  }

  async function pickFolder() {
    setBusy(true);
    setError(null);
    try {
      const picked = await invoke<string | null>("pick_workspace_folder");
      if (picked) await switchTo(picked);
    } catch (pickError) {
      setError(
        pickError instanceof Error ? pickError.message : String(pickError),
      );
    } finally {
      setBusy(false);
    }
  }

  async function revealWorkspace() {
    setOpen(false);
    try {
      await invoke("reveal_path", { path: workspace });
    } catch (revealError) {
      onError?.(
        revealError instanceof Error
          ? revealError.message
          : String(revealError),
      );
    }
  }

  const recentDirs = recent
    .filter((path) => path && path !== workspace)
    .filter((path, index, list) => list.indexOf(path) === index)
    .slice(0, 6);
  const otherWorktrees = worktrees.filter((path) => path !== workspace);

  return (
    <div ref={rootRef} className="relative min-w-0">
      <button
        type="button"
        aria-label={t("切换工作区")}
        title={workspace}
        onClick={() => setOpen((value) => !value)}
        className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <Folder className="h-3.5 w-3.5 shrink-0 text-primary" />
        <span className="max-w-28 truncate @min-[560px]:max-w-40">
          {workspace || t("未选择工作区")}
        </span>
      </button>
      {open ? (
        <div className="app-popover absolute bottom-full left-0 z-30 mb-2 w-[min(380px,calc(100vw-2rem))] overflow-hidden rounded-xl">
          <div className="max-h-[min(26rem,50vh)] overflow-y-auto">
            <section className="border-b border-border py-1">
              <p className="px-3 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                {t("当前目录")}
              </p>
              <div className="flex items-center gap-2 px-3 py-1.5">
                <Folder className="h-4 w-4 shrink-0 text-amber-500" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">
                    {pathName(workspace)}
                  </span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {pathParent(workspace)}
                  </span>
                </span>
                <button
                  type="button"
                  aria-label={t("复制路径")}
                  title={t("复制路径")}
                  onClick={() => void copyPath(workspace)}
                  className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  {copiedPath === workspace ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
                <Check className="h-3.5 w-3.5" />
              </div>
            </section>

            {!isRemote ? (
              <section className="border-b border-border py-1">
                <p className="px-3 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                  {t("输入路径")}
                </p>
                <div className="px-3 pb-2">
                  <input
                    value={pathInput}
                    onChange={(event) => setPathInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === "Enter") void applyPath();
                    }}
                    placeholder={t("输入绝对路径（例如 /home/goose/workspace）")}
                    aria-label={t("输入绝对路径（例如 /home/goose/workspace）")}
                    disabled={busy}
                    className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-xs outline-none"
                  />
                </div>
              </section>
            ) : null}

            {otherWorktrees.length > 0 ? (
              <section className="border-b border-border py-1">
                <p className="px-3 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                  {t("Git 工作树")}
                </p>
                {otherWorktrees.map((path) => (
                  <div
                    key={path}
                    className="flex items-center hover:bg-accent"
                  >
                    <button
                      type="button"
                      onClick={() => void switchTo(path)}
                      className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left"
                    >
                      <GitBranch className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">
                          {pathName(path)}
                        </span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {pathParent(path)}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={t("复制路径")}
                      title={t("复制路径")}
                      onClick={() => void copyPath(path)}
                      className="mr-2 shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      {copiedPath === path ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                ))}
              </section>
            ) : null}

            {recentDirs.length > 0 ? (
              <section className="border-b border-border py-1">
                <p className="px-3 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                  {t("最近的目录")}
                </p>
                {recentDirs.map((path) => (
                  <div
                    key={path}
                    className="flex items-center hover:bg-accent"
                  >
                    <button
                      type="button"
                      onClick={() => void switchTo(path)}
                      className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left"
                    >
                      <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">
                          {pathName(path)}
                        </span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {pathParent(path)}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={t("复制路径")}
                      title={t("复制路径")}
                      onClick={() => void copyPath(path)}
                      className="mr-2 shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      {copiedPath === path ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                ))}
              </section>
            ) : null}

            <button
              type="button"
              onClick={() => void pickFolder()}
              // TECH.md:112 requires the local directory pickers to be *hidden*
              // under a remote scope; `pick_workspace_folder` is not one of the
              // guarded commands, so clicking it opened a local dialog and wrote
              // a local path over the remote workspace.
              disabled={busy || isRemote}
              title={isRemote ? t(REMOTE_UNAVAILABLE_TEXT) : undefined}
              className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent disabled:opacity-50"
            >
              <Plus className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="text-sm">{t("选择目录…")}</span>
            </button>
            <button
              type="button"
              onClick={() => void revealWorkspace()}
              className="flex w-full items-center gap-2 border-t border-border px-3 py-2 text-left hover:bg-accent"
            >
              <FolderOpen className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="text-sm">{t("在文件管理器中打开")}</span>
            </button>
          </div>
          {error ? (
            <p role="alert" className="border-t border-border px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
