import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  ChevronDown,
  ChevronRight,
  FileCode,
  FileCog,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Image,
  RefreshCw,
} from "lucide-react";
import type { DirEntry } from "../workspace";
import { useT } from "../i18n";
import { workspaceName } from "../workspace";

interface NodeState {
  entries?: DirEntry[];
  loading?: boolean;
  error?: string;
}

export interface WorkspaceTreeProps {
  root: string;
  listDir: (relative: string) => Promise<DirEntry[]>;
  onOpenFile: (relative: string) => void;
}

export function WorkspaceTree({
  root,
  listDir,
  onOpenFile,
}: WorkspaceTreeProps) {
  const t = useT();
  const listDirRef = useRef(listDir);
  listDirRef.current = listDir;

  const [nodes, setNodes] = useState<Record<string, NodeState>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  async function load(relative: string, force = false, silent = false) {
    const existing = nodes[relative];
    if (!force && (existing?.entries || existing?.loading)) return;

    if (!silent) {
      setNodes((previous) => ({
        ...previous,
        [relative]: { ...previous[relative], loading: true, error: undefined },
      }));
    }
    try {
      const entries = await listDirRef.current(relative);
      setNodes((previous) => ({
        ...previous,
        [relative]: { entries, loading: false },
      }));
    } catch (error) {
      if (silent) return;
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

  function refresh() {
    const paths = [
      "",
      ...Object.keys(expandedRef.current).filter(
        (path) => expandedRef.current[path],
      ),
    ];
    for (const path of paths) {
      void loadRef.current(path, true, true);
    }
  }

  useEffect(() => {
    setNodes({});
    setExpanded({});
    const timer = setTimeout(() => {
      void load("", true);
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
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void (async () => {
      try {
        const core = await import("@tauri-apps/api/core");
        if (typeof core.invoke !== "function") return;
        const { listen } = await import("@tauri-apps/api/event");
        if (disposed) return;
        unlisten = await listen("workspace-changed", () => {
          if (!disposed) refresh();
        });
        if (disposed) {
          unlisten();
          unlisten = undefined;
          return;
        }
        await core.invoke("watch_workspace", { workspace: root });
      } catch {
        // Polling still refreshes the tree if the watcher is unavailable.
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
      void import("@tauri-apps/api/core")
        .then(({ invoke }) => {
          if (typeof invoke === "function") {
            void invoke("unwatch_workspace").catch(() => {});
          }
        })
        .catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  function toggle(relative: string) {
    const open = !(expanded[relative] ?? false);
    setExpanded((previous) => ({ ...previous, [relative]: open }));
    if (open) void load(relative);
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
        onClick={() => onOpenFile(entry.path)}
        className="flex w-full items-center gap-1.5 truncate rounded px-2 py-1 text-left text-muted-foreground hover:bg-muted hover:text-foreground"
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
          onClick={() => toggle(entry.path)}
          className="flex w-full items-center gap-1 rounded px-2 py-1 text-left hover:bg-muted"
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
          <button
            type="button"
            onClick={() => void load(entry.path, true)}
            className="block text-left text-xs text-destructive"
            style={{ paddingLeft: (depth + 1) * 12 + 8 }}
          >
            {t("加载失败，重试")}
          </button>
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
    <div className="min-h-0 flex-1 overflow-auto p-2 text-sm">
      <div className="mb-2 flex items-center gap-1.5 truncate px-2 font-medium">
        <FolderOpen className="h-4 w-4 text-amber-500" />
        <span className="flex-1 truncate">{workspaceName(root)}</span>
        <button
          type="button"
          onClick={refresh}
          aria-label={t("刷新文件树")}
          title={t("刷新文件树")}
          className="rounded p-1 text-muted-foreground hover:text-foreground"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>
      {rootNode.loading ? (
        <p className="px-2 text-xs text-muted-foreground">{t("加载中…")}</p>
      ) : null}
      {rootNode.error ? (
        <button
          type="button"
          onClick={() => void load("", true)}
          className="px-2 text-left text-xs text-destructive"
        >
          {t("加载失败，重试")}
        </button>
      ) : null}
      {rootNode.entries?.map((entry) =>
        entry.isDir ? renderDirectory(entry, 1) : renderFile(entry, 1),
      )}
    </div>
  );
}
