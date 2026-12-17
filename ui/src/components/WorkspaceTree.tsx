import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getPlatformCapabilities } from "../platform/policy";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ExternalLink,
  FileCode,
  FileCog,
  FileJson,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Image,
  Pencil,
  RefreshCw,
  Trash2,
  Copy,
} from "lucide-react";
import type { DirEntry, DirListing } from "../workspace";
import { REMOTE_UNAVAILABLE_TEXT, useT } from "../i18n";
import { logError } from "../log";
import { workspaceName } from "../workspace";
import { SessionRenameDialog } from "./SessionRenameDialog";
import { createVersionedStorage } from "../settings/schema";
import { remoteBrowseProfileId } from "../remoteStatus";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";
import { useAppStore } from "../state/store";

const EXPANDED_KEY = "zoder.treeExpanded";

function parseExpanded(
  value: unknown,
): Record<string, string[]> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const result: Record<string, string[]> = {};
  for (const [root, paths] of Object.entries(value)) {
    if (!Array.isArray(paths)) continue;
    result[root] = paths.filter((path): path is string => typeof path === "string");
  }
  return result;
}

const expandedStorage = createVersionedStorage<Record<string, string[]>>({
  key: EXPANDED_KEY,
  version: 1,
  empty: () => ({}),
  parse: parseExpanded,
});

function loadExpanded(root: string): Record<string, boolean> {
  const list = expandedStorage.load()[root];
  if (!Array.isArray(list)) return {};
  return Object.fromEntries(list.map((path) => [path, true]));
}

/**
 * Remembered per workspace key, and a remote session's keys are remote absolute
 * paths that are dead the moment the connection drops — `zoder.workspace` is
 * deliberately not written for a remote scope (`enterScope` calls `saveWorkspace`
 * only under its `scope === "local"` guard), and neither is the tree state.
 * Collapsing on reconnect is the honest cost of that rule.
 */
function saveExpanded(
  root: string,
  expanded: Record<string, boolean>,
  isRemote: boolean,
) {
  if (isRemote) return;
  const map = expandedStorage.load();
  map[root] = Object.keys(expanded).filter((path) => expanded[path]);
  expandedStorage.save(map);
}

interface NodeState {
  entries?: DirEntry[];
  loading?: boolean;
  error?: string;
  /** The backend stopped at its entry cap, so this listing is not the whole directory. */
  truncated?: boolean;
}

export interface WorkspaceTreeProps {
  root: string;
  listDir: (relative: string) => Promise<DirListing>;
  onOpenFile: (relative: string) => void;
}

export function WorkspaceTree({
  root,
  listDir,
  onOpenFile,
}: WorkspaceTreeProps) {
  const t = useT();
  const workspaceScope = useAppStore((state) => state.workspaceScope);
  const isRemote = workspaceScope === "remote";
  const disabledReason = isRemote ? t(REMOTE_UNAVAILABLE_TEXT) : undefined;
  const listDirRef = useRef(listDir);
  listDirRef.current = listDir;

  const [nodes, setNodes] = useState<Record<string, NodeState>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [selection, setSelection] = useState<{
    path: string;
    isDir: boolean;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [watcherUnavailable, setWatcherUnavailable] = useState(false);
  const [nameDialog, setNameDialog] = useState<{
    mode: "file" | "folder" | "rename";
    initial: string;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    entry: DirEntry;
  } | null>(null);
  const contextRef = useRef<HTMLDivElement>(null);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const rootEpoch = useRef(0);

  async function load(relative: string, force = false, silent = false) {
    const epoch = rootEpoch.current;
    const existing = nodes[relative];
    if (!force && (existing?.entries || existing?.loading)) return;
    // Decided once per request, from the same gate `App`'s `listDir` uses to pick the
    // command; the rejection path compares it against the live store rather than
    // trusting this closure. Scope alone would claim a remote read for what is really a
    // local one whenever an SSH backend sits in "remote" without a connected session.
    const requestedRemote = remoteBrowseProfileId(useAppStore.getState()) !== null;

    if (!silent) {
      setNodes((previous) => ({
        ...previous,
        [relative]: { ...previous[relative], loading: true, error: undefined },
      }));
    }
    try {
      const listing = await listDirRef.current(relative);
      if (rootEpoch.current !== epoch) return;
      setNodes((previous) => ({
        ...previous,
        [relative]: {
          entries: listing.entries,
          truncated: listing.truncated,
          loading: false,
        },
      }));
    } catch (error) {
      if (rootEpoch.current !== epoch) return;
      if (silent) return;
      // A remote read that rejects after the session stopped being browseable is a
      // result nobody cares about: the tree is already re-listing, so the refusal the
      // backend is contractually obliged to return ("此操作只在远程工作区模式下可用") must
      // not paint the panel red. Still browseable means the refusal is the answer to a
      // question the user is actually asking — out-of-root, over-cap, backend failure —
      // and the already-sanitized Chinese string is shown verbatim.
      //
      // Re-check the gate the request was admitted by, not the scope: `disconnectRemote`
      // clears `remoteState` in its closing `set` — and `remoteProfileId` as well, but
      // only on the branch where the stop succeeded, since the failure branch keeps the id
      // and reports `error` — before it awaits the scope handover, so a rejection landing
      // in that window would still see scope "remote" and be treated as a live answer.
      if (requestedRemote && !remoteBrowseProfileId(useAppStore.getState())) {
        setNodes((previous) => ({
          ...previous,
          // The node must not stay `loading`: nothing else clears it, and a stranded
          // flag blocks `load()` for this path until the root changes.
          [relative]: { ...previous[relative], loading: false },
        }));
        return;
      }
      setNodes((previous) => ({
        ...previous,
        [relative]: {
          loading: false,
          error: error instanceof Error ? error.message : String(error),
        },
      }));
    }
  }

  const loadRef = useRef(load);
  loadRef.current = load;

  function refresh(paths?: string[]) {
    if (!paths || paths.length === 0 || paths.includes("")) {
      const fullPaths = [
        "",
        ...Object.keys(expandedRef.current).filter(
          (path) => expandedRef.current[path],
        ),
      ];
      for (const path of fullPaths) {
        void loadRef.current(path, true, true);
      }
      return;
    }
    const targets = new Set<string>();
    for (const path of paths) {
      const normalized = path.replace(/\\/g, "/");
      const slash = normalized.lastIndexOf("/");
      targets.add(slash < 0 ? "" : normalized.slice(0, slash));
      if (expandedRef.current[normalized]) targets.add(normalized);
    }
    for (const target of targets) {
      if (target === "" || expandedRef.current[target]) {
        void loadRef.current(target, true, true);
      }
    }
  }

  useEffect(() => {
    rootEpoch.current += 1;
    const stored = loadExpanded(root);
    setNodes({});
    setExpanded(stored);
    setSelection(null);
    setActionError(null);
    const timer = setTimeout(() => {
      void load("", true).then(() => {
        for (const path of Object.keys(stored)) {
          void load(path, true, true);
        }
      });
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  useEffect(() => {
    const onFocus = () => refresh();
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  useEffect(() => {
    // Remote listings refresh when the user asks (toolbar / focus), never on a
    // timer: each poll would be an SFTP round trip per expanded directory.
    // Local listings use the backend watcher; polling is only the fallback.
    if (isRemote || !watcherUnavailable) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, isRemote, watcherUnavailable]);

  useEffect(() => {
    // `workspace-changed` and `watch_workspace` describe the local filesystem
    // watcher; the backend refuses it in remote scope (`watch_workspace` and
    // `unwatch_workspace` both open with `require_local_scope`), so subscribing here would
    // only produce a refusal on every mount.
    setWatcherUnavailable(false);
    if (isRemote) return;
    if (!getPlatformCapabilities().workspaceFiles || typeof invoke !== "function") {
      setWatcherUnavailable(true);
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (disposed) return;
        unlisten = await listen<string[]>("workspace-changed", (event) => {
          if (!disposed) {
            refresh(Array.isArray(event.payload) ? event.payload : undefined);
          }
        });
        if (disposed) {
          unlisten();
          unlisten = undefined;
          return;
        }
        await invoke("watch_workspace", { workspace: root });
      } catch (error) {
        // Polling still refreshes the tree if the watcher is unavailable.
        logError("watch-workspace", error);
        if (!disposed) setWatcherUnavailable(true);
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
      if (typeof invoke === "function") {
        void invoke("unwatch_workspace").catch((error) =>
          logError("unwatch-workspace", error),
        );
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  function toggle(relative: string) {
    const open = !(expanded[relative] ?? false);
    const next = { ...expanded, [relative]: open };
    setExpanded(next);
    saveExpanded(root, next, isRemote);
    if (open) void load(relative);
  }

  function parentOf(path: string) {
    const index = path.lastIndexOf("/");
    return index >= 0 ? path.slice(0, index) : "";
  }

  function baseName(path: string) {
    const index = path.lastIndexOf("/");
    return index >= 0 ? path.slice(index + 1) : path;
  }

  function targetDir() {
    if (!selection) return "";
    return selection.isDir ? selection.path : parentOf(selection.path);
  }

  function actionMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }

  function startCreate(isDir: boolean) {
    setActionError(null);
    setNameDialog({ mode: isDir ? "folder" : "file", initial: "" });
  }

  function startRename() {
    if (!selection) return;
    setActionError(null);
    setNameDialog({
      mode: "rename",
      initial: baseName(selection.path),
    });
  }

  async function submitName(name: string) {
    const mode = nameDialog?.mode;
    if (!mode) return;

    if (mode === "rename") {
      if (!selection) return;
      const parent = parentOf(selection.path);
      const to = parent ? `${parent}/${name}` : name;
      await invoke("rename_workspace_entry", {
        workspace: root,
        from: selection.path,
        to,
      });
      setSelection({ path: to, isDir: selection.isDir });
      setNodes({});
      setExpanded({});
      await load("", true);
      return;
    }

    const dir = targetDir();
    const relative = dir ? `${dir}/${name}` : name;
    await invoke("create_workspace_entry", {
      workspace: root,
      relative,
      isDir: mode === "folder",
    });
    if (dir) {
      setExpanded((previous) => ({ ...previous, [dir]: true }));
      await load(dir, true, true);
    }
    refresh();
    if (mode === "file") onOpenFile(relative);
  }

  // Escape closes the context menu through the dispatcher; the outside-click effect
  // below stays as the pointer path.
  useShortcutScope("dialog", {
    onEscape: () => setContextMenu(null),
    isEnabled: () => contextMenu !== null,
  });

  useEffect(() => {
    if (!contextMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!contextRef.current?.contains(event.target as Node)) {
        setContextMenu(null);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [contextMenu]);

  function absolutePath(relative: string) {
    // A remote entry is already an absolute path confined by the backend's
    // `resolve_within`; joining it onto the remote root would double the prefix, and
    // the UI must not do path arithmetic at all (SC-003 keeps the only gate in Rust).
    if (isRemote) return relative;
    const separator = root.includes("\\") ? "\\" : "/";
    return `${root.replace(/[\/]+$/, "")}${separator}${relative}`;
  }

  async function copyEntryPath(entry: DirEntry) {
    try {
      await navigator.clipboard.writeText(absolutePath(entry.path));
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  async function revealEntry(entry: DirEntry) {
    try {
      await invoke("reveal_path", { path: absolutePath(entry.path) });
    } catch (error) {
      setActionError(actionMessage(error));
    }
  }

  function openContextMenu(
    event: React.MouseEvent,
    entry: DirEntry,
  ) {
    event.preventDefault();
    event.stopPropagation();
    setSelection({ path: entry.path, isDir: entry.isDir });
    setContextMenu({
      x: Math.min(event.clientX, window.innerWidth - 220),
      y: Math.min(event.clientY, window.innerHeight - 280),
      entry,
    });
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setActionError(null);
    try {
      await invoke("delete_workspace_entry", {
        workspace: root,
        relative: deleteTarget,
      });
      setDeleteTarget(null);
      setSelection(null);
      refresh();
    } catch (error) {
      setDeleteTarget(null);
      setActionError(actionMessage(error));
    }
  }

  function fileIcon(name: string) {
    const ext = name.split(".").pop()?.toLowerCase() ?? "";
    if (
      [
        "ts",
        "tsx",
        "js",
        "jsx",
        "mjs",
        "cjs",
        "rs",
        "py",
        "go",
        "java",
        "c",
        "h",
        "cpp",
        "cs",
        "rb",
        "php",
        "sh",
        "ps1",
        "css",
        "html",
        "vue",
        "svelte",
      ].includes(ext)
    ) {
      return { Icon: FileCode, className: "text-sky-600 dark:text-sky-400" };
    }
    if (ext === "json" || ext === "jsonc") {
      return { Icon: FileJson, className: "text-amber-600 dark:text-amber-400" };
    }
    if (["png", "jpg", "jpeg", "gif", "svg", "webp", "ico", "bmp"].includes(ext)) {
      return { Icon: Image, className: "text-emerald-600 dark:text-emerald-400" };
    }
    if (["yaml", "yml", "toml", "ini", "env", "lock", "cfg", "conf"].includes(ext)) {
      return { Icon: FileCog, className: "text-violet-600 dark:text-violet-400" };
    }
    return { Icon: FileText, className: "text-muted-foreground" };
  }

  function renderFile(entry: DirEntry, depth: number) {
    const { Icon, className } = fileIcon(entry.name);
    return (
      <button
        key={entry.path}
        type="button"
        onContextMenu={(event) => openContextMenu(event, entry)}
        onClick={() => {
          setSelection({ path: entry.path, isDir: false });
          onOpenFile(entry.path);
        }}
        className={`flex w-full items-center gap-1.5 truncate rounded px-2 py-1 text-left hover:bg-accent hover:text-foreground ${
          selection?.path === entry.path
            ? "bg-accent text-foreground"
            : "text-muted-foreground"
        }`}
        style={{ paddingLeft: depth * 12 + 8 }}
      >
        <Icon className={`h-3.5 w-3.5 shrink-0 ${className}`} />
        <span className="truncate">{entry.name}</span>
      </button>
    );
  }

  function renderDirectory(entry: DirEntry, depth: number) {
    const node = nodes[entry.path] ?? {};
    const open = expanded[entry.path] ?? false;

    return (
      <div key={entry.path}>
        <button
          type="button"
          onContextMenu={(event) => openContextMenu(event, entry)}
          onClick={() => {
            setSelection({ path: entry.path, isDir: true });
            toggle(entry.path);
          }}
          className={`flex w-full items-center gap-1 rounded px-2 py-1 text-left hover:bg-accent ${
            selection?.path === entry.path ? "bg-accent" : ""
          }`}
          style={{ paddingLeft: depth * 12 }}
        >
          <span className="flex w-3.5 shrink-0 items-center text-muted-foreground">
            {open ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </span>
          {open ? (
            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" />
          ) : (
            <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" />
          )}
          <span className="truncate">{entry.name}</span>
        </button>
        {open && node.loading ? (
          <div
            className="text-xs text-muted-foreground"
            style={{ paddingLeft: (depth + 1) * 12 + 8 }}
          >
            {t("加载中…")}
          </div>
        ) : null}
        {open && node.error ? (
          <>
            {/* The backend refusal is already Chinese, already sanitized and already
                classified; showing it verbatim is the point (AC-007) — "加载失败" alone
                would hide whether the cause was an escape, a cap or a dead channel. */}
            <p
              role="alert"
              className="break-all text-xs text-destructive"
              style={{ paddingLeft: (depth + 1) * 12 + 8 }}
            >
              {node.error}
            </p>
            <button
              type="button"
              onClick={() => void load(entry.path, true)}
              className="block text-left text-xs text-destructive"
              style={{ paddingLeft: (depth + 1) * 12 + 8 }}
            >
              {t("加载失败，重试")}
            </button>
          </>
        ) : null}
        {open && node.truncated ? (
          <p
            role="status"
            className="text-xs text-amber-600 dark:text-amber-400"
            style={{ paddingLeft: (depth + 1) * 12 + 8 }}
          >
            {t("条目过多，此目录仅显示部分结果")}
          </p>
        ) : null}
        {open
          ? node.entries?.map((child) =>
              child.isDir
                ? renderDirectory(child, depth + 1)
                : renderFile(child, depth + 1),
            )
          : null}
      </div>
    );
  }

  const rootNode = nodes[""] ?? {};

  return (
    <div className="app-scroll min-h-0 flex-1 overflow-auto p-2 text-sm">
      <div className="mb-2 flex items-center gap-1.5 truncate px-2 font-medium">
        <FolderOpen className="h-4 w-4 text-amber-500" />
        <span className="flex-1 truncate">{workspaceName(root)}</span>
        <button
          type="button"
          onClick={() => startCreate(false)}
          disabled={isRemote}
          aria-label={t("新建文件")}
          title={disabledReason ?? t("新建文件")}
          className="rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-40"
        >
          <FilePlus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => startCreate(true)}
          disabled={isRemote}
          aria-label={t("新建文件夹")}
          title={disabledReason ?? t("新建文件夹")}
          className="rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-40"
        >
          <FolderPlus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={startRename}
          disabled={!selection || isRemote}
          aria-label={t("重命名")}
          title={disabledReason ?? t("重命名")}
          className="rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-40"
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            if (selection) setDeleteTarget(selection.path);
          }}
          disabled={!selection || isRemote}
          aria-label={t("删除")}
          title={disabledReason ?? t("删除")}
          className="rounded p-1 text-muted-foreground hover:text-destructive disabled:opacity-40"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            setExpanded({});
            saveExpanded(root, {}, isRemote);
          }}
          aria-label={t("折叠")}
          title={t("折叠")}
          className="rounded p-1 text-muted-foreground hover:text-foreground"
        >
          <ChevronsDownUp className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => refresh()}
          aria-label={t("刷新文件树")}
          title={t("刷新文件树")}
          className="rounded p-1 text-muted-foreground hover:text-foreground"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>
      {isRemote ? (
        // Not the old blanket "此功能不可用": browsing works here now, so claiming the
        // panel is unavailable next to a directory listing would be false copy. The
        // write entries keep the per-button reason (`disabledReason`) above.
        <p role="status" className="mb-2 px-2 text-xs text-muted-foreground">
          {t("远程目录为只读浏览，新建、重命名与删除不可用")}
        </p>
      ) : null}
      {actionError ? (
        <p role="alert" className="mb-2 px-2 text-xs text-destructive">
          {actionError}
        </p>
      ) : null}
      {rootNode.loading ? (
        <p className="px-2 text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : null}
      {rootNode.error ? (
        <>
          <p role="alert" className="break-all px-2 text-xs text-destructive">
            {rootNode.error}
          </p>
          <button
            type="button"
            onClick={() => void load("", true)}
            className="px-2 text-left text-xs text-destructive"
          >
            {t("加载失败，重试")}
          </button>
        </>
      ) : null}
      {rootNode.truncated ? (
        <p role="status" className="px-2 text-xs text-amber-600 dark:text-amber-400">
          {t("条目过多，此目录仅显示部分结果")}
        </p>
      ) : null}
      {rootNode.entries?.map((entry) =>
        entry.isDir ? renderDirectory(entry, 1) : renderFile(entry, 1),
      )}
      {contextMenu ? (
        <div
          ref={contextRef}
          className="app-popover fixed z-50 w-52 overflow-hidden rounded-lg py-1 text-sm"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          {contextMenu.entry.isDir ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  startCreate(false);
                }}
                disabled={isRemote}
                title={disabledReason}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent disabled:opacity-40"
              >
                <FilePlus className="h-3.5 w-3.5 text-muted-foreground" />
                {t("新建文件")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  startCreate(true);
                }}
                disabled={isRemote}
                title={disabledReason}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent disabled:opacity-40"
              >
                <FolderPlus className="h-3.5 w-3.5 text-muted-foreground" />
                {t("新建文件夹")}
              </button>
              <div className="my-1 border-t border-border" />
            </>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setContextMenu(null);
              startRename();
            }}
            disabled={isRemote}
            title={disabledReason}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent disabled:opacity-40"
          >
            <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
            {t("重命名")}
          </button>
          <button
            type="button"
            onClick={() => {
              setContextMenu(null);
              setDeleteTarget(contextMenu.entry.path);
            }}
            disabled={isRemote}
            title={disabledReason}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-destructive hover:bg-accent disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t("删除")}
          </button>
          <div className="my-1 border-t border-border" />
          <button
            type="button"
            onClick={() => {
              void copyEntryPath(contextMenu.entry);
              setContextMenu(null);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
          >
            <Copy className="h-3.5 w-3.5 text-muted-foreground" />
            {t("复制路径")}
          </button>
          <button
            type="button"
            onClick={() => {
              void revealEntry(contextMenu.entry);
              setContextMenu(null);
            }}
            // `reveal_path` / `open_path` hand a path to the local shell and are
            // guarded by `require_local_scope` at the top of each command: a remote
            // absolute path would be refused there, so the UI says so up front
            // instead of surfacing a backend rejection as an action error.
            disabled={isRemote}
            title={disabledReason}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent disabled:opacity-40"
          >
            <FolderOpen className="h-3.5 w-3.5 text-muted-foreground" />
            {t("在文件夹显示")}
          </button>
          {!contextMenu.entry.isDir ? (
            <button
              type="button"
              onClick={() => {
                void invoke("open_path", {
                  path: absolutePath(contextMenu.entry.path),
                }).catch((error) => setActionError(actionMessage(error)));
                setContextMenu(null);
              }}
              disabled={isRemote}
              title={disabledReason}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent disabled:opacity-40"
            >
              <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
              {t("用系统默认程序打开")}
            </button>
          ) : null}
        </div>
      ) : null}
      <SessionRenameDialog
        open={nameDialog !== null}
        initialTitle={nameDialog?.initial ?? ""}
        heading={
          nameDialog?.mode === "file"
            ? t("新建文件")
            : nameDialog?.mode === "folder"
              ? t("新建文件夹")
              : t("重命名")
        }
        label={t("名称")}
        emptyError={t("请输入名称")}
        onClose={() => setNameDialog(null)}
        onSubmit={submitName}
      />
      {deleteTarget ? (
        <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
          <section
            role="dialog"
            aria-modal="true"
            className="app-dialog w-full max-w-sm rounded-2xl p-6"
          >
            <h2 className="text-lg font-semibold">
              {t("删除“{name}”？", { name: baseName(deleteTarget) })}
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              {t("删除后无法恢复。")}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-md border border-border px-3 py-1.5 text-sm"
              >
                {t("取消")}
              </button>
              <button
                type="button"
                onClick={() => void confirmDelete()}
                className="rounded-md bg-destructive px-3 py-1.5 text-sm text-destructive-foreground"
              >
                {t("删除")}
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
