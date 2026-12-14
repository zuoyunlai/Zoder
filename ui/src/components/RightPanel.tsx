import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Copy, Folder, FolderOpen, PanelRightClose, Search, X } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import {
  getPlatformCapabilities,
  type PlatformCapabilities,
} from "../platform/policy";
import { REMOTE_UNAVAILABLE_TEXT, useT } from "../i18n";
import type { DirListing } from "../workspace";
import { searchWorkspaceSymbols, type WorkspaceSymbol } from "../symbols";
import { FileOutline } from "./FileOutline";
import { MarkdownOutline } from "./MarkdownOutline";
import type { MarkdownSection } from "../markdownSections";
import { FilePreview, type FileSelection } from "./FilePreview";
import { SpecPanel } from "./SpecPanel";
import { specIdFromPath } from "../specs";
import type { FileMeta } from "../filePreview/registry";
import { useFeature } from "../features";
import { SymbolSearchList } from "./SymbolSearchList";
import { WorkspaceTree } from "./WorkspaceTree";
import { useAppStore } from "../state/store";
import {
  resolveRightPanelModes,
  type RightPanelModeId,
} from "../extensionPoints/rightPanelModes";
import { ExtensionBoundary } from "../extensionPoints/ExtensionBoundary";

export interface RightPanelProps {
  workspace: string;
  listDir: (relative: string) => Promise<DirListing>;
  selectedFile: string | null;
  fileContent: string | null;
  fileImage?: string | null;
  fileUrl?: string | null;
  fileMeta?: FileMeta | null;
  fileError: string | null;
  initialLine?: number | null;
  onOpenFile: (path: string) => void;
  onCloseFile: () => void;
  onClosePanel: () => void;
  onSaveFile?: (content: string) => Promise<void>;
  onAttachSelection?: (path: string, selection: FileSelection) => void;
  onAttachSection?: (path: string, section: MarkdownSection) => void;
  onFileDirtyChange?: (dirty: boolean) => void;
  onSearchFiles?: (query: string) => Promise<string[]>;
  previewUrl?: string | null;
  onClosePreview?: () => void;
  desktop: boolean;
  platform?: PlatformCapabilities;
}

interface ContentMatch {
  path: string;
  line: number;
  text: string;
}

export function RightPanel({
  workspace,
  listDir,
  selectedFile,
  fileContent,
  fileImage,
  fileUrl,
  fileMeta,
  fileError,
  initialLine,
  onOpenFile,
  onCloseFile,
  onClosePanel,
  onSaveFile,
  onAttachSelection,
  onAttachSection,
  onFileDirtyChange,
  onSearchFiles,
  previewUrl,
  onClosePreview,
  desktop,
  platform: platformOverride,
}: RightPanelProps) {
  const t = useT();
  const platform = platformOverride ?? getPlatformCapabilities();
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [results, setResults] = useState<string[]>([]);
  const [searchingMode, setSearchingMode] = useState<string | null>(null);
  const beginSearch = (mode: string) => setSearchingMode(mode);
  const endSearch = (mode: string) =>
    setSearchingMode((current) => (current === mode ? null : current));
  const [searchError, setSearchError] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [searchMode, setSearchMode] = useState<RightPanelModeId>("files");
  const specId = selectedFile ? specIdFromPath(selectedFile) : null;
  const [specView, setSpecView] = useState<"spec" | "file">("spec");
  const suppressSpecReset = useRef(false);
  useEffect(() => {
    if (suppressSpecReset.current) {
      suppressSpecReset.current = false;
      return;
    }
    setSpecView("spec");
  }, [selectedFile]);
  const previewEnabled = useFeature("Preview");
  const symbolIndexEnabled = useFeature("SymbolIndex");
  // Remote scope: `open_path` is local-scope only (workspace.rs:2147) and the symbol
  // index / LSP commands are refused the same way (symbol_index.rs:536/600), so the
  // panel must not offer an escape hatch or an outline that can only fail.
  const isRemote = useAppStore((state) => state.workspaceScope) === "remote";

  useEffect(() => {
    if (previewUrl && previewEnabled) {
      setSearchMode("preview");
    } else {
      setSearchMode((mode) => (mode === "preview" ? "files" : mode));
    }
  }, [previewUrl, previewEnabled]);

  useEffect(() => {
    if (
      (!symbolIndexEnabled && searchMode === "symbols") ||
      (!previewEnabled && searchMode === "preview")
    ) {
      setSearchMode("files");
    }
  }, [symbolIndexEnabled, previewEnabled, searchMode]);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matches, setMatches] = useState<ContentMatch[]>([]);
  const [symbolResults, setSymbolResults] = useState<WorkspaceSymbol[]>([]);
  const [copiedMatch, setCopiedMatch] = useState<string | null>(null);
  const [pendingLine, setPendingLine] = useState<{
    path: string;
    line: number;
  } | null>(null);
  const [fileDirty, setFileDirty] = useState(false);

  useEffect(() => {
    if (!selectedFile) {
      setFileDirty(false);
      onFileDirtyChange?.(false);
    }
  }, [selectedFile, onFileDirtyChange]);

  function confirmDiscardFile() {
    return !fileDirty || window.confirm(t("放弃未保存的修改？"));
  }

  function openFile(path: string, line?: number) {
    setPendingLine(line ? { path, line } : null);
    onOpenFile(path);
  }

  function openSpecItem(path: string, line?: number) {
    if (path !== selectedFile) suppressSpecReset.current = true;
    setSpecView("file");
    openFile(path, line);
  }

  function absolutePath(relative: string) {
    // A remote selection is already the backend's confined absolute path; joining the
    // remote root in front of it would double the prefix, and the UI does no path
    // arithmetic of its own (SC-003).
    if (isRemote) return relative;
    const separator = workspace.includes("\\") ? "\\" : "/";
    return `${workspace.replace(/[\/]+$/, "")}${separator}${relative}`;
  }

  async function copyResultPath(relative: string) {
    try {
      await navigator.clipboard.writeText(absolutePath(relative));
      setCopiedPath(relative);
      window.setTimeout(() => setCopiedPath(null), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  async function copyMatchPath(match: ContentMatch) {
    try {
      await navigator.clipboard.writeText(absolutePath(match.path));
      setCopiedMatch(`${match.path}:${match.line}`);
      window.setTimeout(() => setCopiedMatch(null), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const query = debouncedSearch.trim();
    // Remote scope: `onSearchFiles` walks the local tree, so the box is disabled
    // below and no query may fire here either (R3b F-08).
    if (isRemote || searchMode !== "files" || !onSearchFiles || !query) {
      setResults([]);
      endSearch("files");
      setSearchError(null);
      return;
    }
    let cancelled = false;
    beginSearch("files");
    setSearchError(null);
    void onSearchFiles(query)
      .then((paths) => {
        if (!cancelled) setResults(paths);
      })
      .catch((error) => {
        if (!cancelled) {
          setSearchError(
            error instanceof Error ? error.message : String(error),
          );
        }
      })
      .finally(() => {
        if (!cancelled) endSearch("files");
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedSearch, onSearchFiles, searchMode, isRemote]);

  useEffect(() => {
    const query = debouncedSearch.trim();
    if (isRemote || searchMode !== "content" || !query || !platform.fileSearch) {
      setMatches([]);
      endSearch("content");
      return;
    }
    let cancelled = false;
    beginSearch("content");
    setSearchError(null);
    void invoke<ContentMatch[]>("search_workspace_contents", {
      workspace,
      query,
      limit: 50,
      caseSensitive,
    })
      .then((found) => {
        if (!cancelled) setMatches(Array.isArray(found) ? found : []);
      })
      .catch((error) => {
        if (!cancelled) {
          setSearchError(
            error instanceof Error ? error.message : String(error),
          );
        }
      })
      .finally(() => {
        if (!cancelled) endSearch("content");
      });
    return () => {
      cancelled = true;
    };
  }, [searchMode, debouncedSearch, workspace, caseSensitive, isRemote]);

  useEffect(() => {
    const query = debouncedSearch.trim();
    if (isRemote || searchMode !== "symbols" || !query || !symbolIndexEnabled) {
      setSymbolResults([]);
      endSearch("symbols");
      return;
    }
    let cancelled = false;
    beginSearch("symbols");
    setSearchError(null);
    void searchWorkspaceSymbols(workspace, query, 100)
      .then((found) => {
        if (!cancelled) {
          setSymbolResults(Array.isArray(found) ? found : []);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setSearchError(
            error instanceof Error ? error.message : String(error),
          );
        }
      })
      .finally(() => {
        if (!cancelled) endSearch("symbols");
      });
    return () => {
      cancelled = true;
    };
  }, [searchMode, debouncedSearch, workspace, symbolIndexEnabled, isRemote]);

  const searching = searchingMode === searchMode;

  const activeQuery = debouncedSearch.trim();
  const showSearch = Boolean(onSearchFiles || platform.fileSearch) && !selectedFile;
  const searchModes = resolveRightPanelModes((feature) =>
    feature === "SymbolIndex"
      ? symbolIndexEnabled
      : feature === "Preview"
        ? previewEnabled
        : false,
  );
  const ActiveModeContent = searchModes.find(
    (mode) => mode.id === searchMode,
  )?.render;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <span className="flex items-center gap-2 text-sm font-semibold">
          <Folder className="h-4 w-4 text-muted-foreground" />
          {t("文件")}
        </span>
        <div className="flex items-center gap-1">
          {specId ? (
            <div className="flex items-center gap-0.5 rounded-md border border-border p-0.5 text-[11px]">
              <button
                type="button"
                aria-pressed={specView === "spec"}
                onClick={() => setSpecView("spec")}
                className={`rounded px-1.5 py-0.5 ${
                  specView === "spec"
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t("规格")}
              </button>
              <button
                type="button"
                aria-pressed={specView === "file"}
                onClick={() => setSpecView("file")}
                className={`rounded px-1.5 py-0.5 ${
                  specView === "file"
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t("文件")}
              </button>
            </div>
          ) : null}
          {selectedFile ? (
            <button
              type="button"
              onClick={() => {
                if (confirmDiscardFile()) onCloseFile();
              }}
              aria-label={t("返回文件列表")}
              title={t("返回文件列表")}
              className="rounded p-1 text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              if (confirmDiscardFile()) onClosePanel();
            }}
            aria-label={desktop ? t("收起文件面板") : t("关闭文件面板")}
            title={desktop ? t("收起文件面板") : t("关闭文件面板")}
            className="rounded p-1 text-muted-foreground hover:text-foreground"
          >
            <PanelRightClose className="h-4 w-4" />
          </button>
        </div>
      </div>

      {showSearch ? (
        <div className="border-b border-border px-3 py-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setSearch("");
                  return;
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (
                    search.trim().toLowerCase() !==
                    debouncedSearch.trim().toLowerCase()
                  ) {
                    return;
                  }
                  if (searchMode === "content") {
                    const first = matches[0];
                    if (first) openFile(first.path, first.line);
                  } else if (searchMode === "symbols") {
                    const first = symbolResults[0];
                    if (first) openFile(first.file, first.line);
                  } else {
                    const first = results[0];
                    if (first) openFile(first);
                  }
                }
              }}
              aria-label={t("搜索文件")}
              // Remote scope: the search commands are local-only, so the box is
              // disabled in place of a dialog that would only repeat the refusal
              // (R3b F-08). The reason is readable, not just a greyed control.
              disabled={isRemote}
              title={isRemote ? t(REMOTE_UNAVAILABLE_TEXT) : undefined}
              placeholder={
                isRemote
                  ? t(REMOTE_UNAVAILABLE_TEXT)
                  : searchMode === "content"
                    ? t("搜索文件内容")
                    : searchMode === "symbols"
                      ? t("搜索符号")
                      : t("搜索文件")
              }
              className="w-full rounded-md border border-input bg-background py-1.5 pl-7 pr-7 text-sm disabled:cursor-not-allowed disabled:opacity-60"
            />
            {search ? (
              <button
                type="button"
                aria-label={t("清除搜索")}
                onClick={() => setSearch("")}
                className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            {searchModes.map((mode) => (
              <button
                key={mode.id}
                type="button"
                aria-pressed={searchMode === mode.id}
                onClick={() => setSearchMode(mode.id)}
                className={`rounded-full border px-2 py-0.5 text-[11px] ${
                  searchMode === mode.id
                    ? "border-primary/50 bg-primary/10 text-foreground"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                {t(mode.label)}
              </button>
            ))}
            {searchMode === "content" ? (
              <button
                type="button"
                aria-pressed={caseSensitive}
                onClick={() => setCaseSensitive((value) => !value)}
                className={`rounded-full border px-2 py-0.5 text-[11px] ${
                  caseSensitive
                    ? "border-primary/50 bg-primary/10 text-foreground"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                {t("区分大小写")}
              </button>
            ) : null}
            {activeQuery && !searching ? (
              <span className="text-[11px] text-muted-foreground">
                {searchMode === "content"
                  ? t("{count} 处匹配", { count: matches.length })
                  : searchMode === "symbols"
                    ? t("{count} 个符号", { count: symbolResults.length })
                    : t("{count} 个文件", { count: results.length })}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {ActiveModeContent ? (
        <ExtensionBoundary extensionId={`rightPanel.mode:${searchMode}`}>
          <ActiveModeContent
            workspace={workspace}
            selectedFile={selectedFile}
            fileContent={fileContent}
            onOpenFile={onOpenFile}
            onClosePanel={onClosePanel}
          />
        </ExtensionBoundary>
      ) : searchMode === "preview" && previewEnabled ? (
        previewUrl ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs text-muted-foreground">
                {previewUrl}
              </span>
              {onClosePreview ? (
                <button
                  type="button"
                  aria-label={t("关闭预览")}
                  title={t("关闭预览")}
                  onClick={onClosePreview}
                  className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
            <iframe
              title={t("预览")}
              src={previewUrl}
              sandbox="allow-scripts allow-same-origin allow-forms allow-modals"
              className="h-full min-h-0 w-full flex-1 rounded border border-border bg-white"
            />
          </div>
        ) : (
          <p className="p-3 text-xs text-muted-foreground">
            {t("还没有打开预览。在工具输出中点击「预览」开始。")}
          </p>
        )
      ) : selectedFile ? (
        specId && specView === "spec" && fileContent !== null && !fileError ? (
          <SpecPanel
            workspace={workspace}
            specId={specId}
            selectedFile={selectedFile}
            fileContent={fileContent}
            onOpenFile={openSpecItem}
          />
        ) : fileError ? (
          <div className="space-y-2 p-3">
            <p className="text-sm text-destructive">{fileError}</p>
            {platform.openPath && !isRemote ? (
              <button
                type="button"
                onClick={() => {
                  void invoke("open_path", {
                    path: absolutePath(selectedFile),
                  }).catch(() => {});
                }}
                className="rounded-md border border-border px-3 py-1.5 text-sm"
              >
                {t("用系统默认程序打开")}
              </button>
            ) : null}
          </div>
        ) : fileContent !== null || fileImage || fileUrl || fileMeta ? (
          <>
            {!fileImage &&
            fileMeta?.kind === "markdown" &&
            fileContent !== null &&
            onAttachSection ? (
              <MarkdownOutline
                path={selectedFile}
                content={fileContent}
                onSelect={(line) => openFile(selectedFile, line)}
                onAttach={(section) =>
                  onAttachSection(selectedFile, section)
                }
              />
            ) : !fileImage &&
              !isRemote &&
              symbolIndexEnabled &&
              (!fileMeta ||
                fileMeta.kind === "text" ||
                fileMeta.kind === "markdown") ? (
              <FileOutline
                workspace={workspace}
                path={selectedFile}
                onSelect={(line) => openFile(selectedFile, line)}
              />
            ) : null}
            <FilePreview
              path={selectedFile}
              content={fileContent ?? ""}
              image={fileImage}
              url={fileUrl}
              meta={fileMeta}
              markdownPreview={fileMeta?.kind === "markdown"}
              workspace={workspace}
              initialLine={
                initialLine ??
                (pendingLine?.path === selectedFile
                  ? pendingLine.line
                  : undefined)
              }
              onClose={() => {
                setPendingLine(null);
                onCloseFile();
              }}
              onSave={onSaveFile}
              onDirtyChange={(dirty) => {
                setFileDirty(dirty);
                onFileDirtyChange?.(dirty);
              }}
              onAttachSelection={
                onAttachSelection
                  ? (selection) => onAttachSelection(selectedFile, selection)
                  : undefined
              }
            />
          </>
        ) : (
          <p className="p-3 text-xs text-muted-foreground">{t("加载中…")}</p>
        )
      ) : search.trim() ? (
        <div className="app-scroll min-h-0 flex-1 overflow-auto p-2 text-sm">
          {searching ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">{t("搜索中…")}</p>
          ) : searchError ? (
            <p role="alert" className="px-2 py-1 text-xs text-destructive">
              {searchError}
            </p>
          ) : searchMode === "symbols" && symbolIndexEnabled ? (
            <SymbolSearchList
              symbols={symbolResults}
              onOpen={(symbol) => openFile(symbol.file, symbol.line)}
            />
          ) : searchMode === "content" ? (
            <>
              {matches.length === 0 ? (
              <p className="px-2 py-1 text-xs text-muted-foreground">
                {t("未找到匹配内容")}
              </p>
            ) : (
              <ul>
                {matches.map((match) => {
                  const key = `${match.path}:${match.line}`;
                  return (
                    <li
                      key={key}
                      className="group relative flex items-start rounded hover:bg-accent"
                    >
                      <button
                        type="button"
                        onClick={() => openFile(match.path, match.line)}
                        title={key}
                        className="min-w-0 flex-1 px-2 py-1 text-left transition-[padding] group-hover:pr-14"
                      >
                        <span className="block truncate text-xs font-medium">
                          {key}
                        </span>
                        <span className="block truncate font-mono text-[11px] text-muted-foreground">
                          {match.text.trim()}
                        </span>
                      </button>
                      <span className="absolute right-1 top-1 flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                        <button
                          type="button"
                          aria-label={t("复制路径")}
                          title={t("复制路径")}
                          onClick={() => void copyMatchPath(match)}
                          className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                        >
                          {copiedMatch === key ? (
                            <Check className="h-3.5 w-3.5" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          aria-label={t("在文件夹显示")}
                          title={t("在文件夹显示")}
                          onClick={() => {
                            void invoke("reveal_path", {
                              path: absolutePath(match.path),
                            }).catch(() => {});
                          }}
                          className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {matches.length >= 50 ? (
              <p className="px-2 py-1 text-[11px] text-muted-foreground">
                {t("仅显示前 50 处匹配")}
              </p>
            ) : null}
            </>
          ) : results.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">
              {t("未找到文件")}
            </p>
          ) : (
            <ul>
              {results.map((path) => (
                <li
                  key={path}
                  className="group relative flex items-center rounded hover:bg-accent"
                >
                  <button
                    type="button"
                    onClick={() => openFile(path)}
                    title={path}
                    className="min-w-0 flex-1 truncate px-2 py-1 text-left text-muted-foreground transition-[padding] group-hover:pr-14 group-hover:text-foreground"
                  >
                    {path}
                  </button>
                  <span className="absolute right-1 flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                    <button
                      type="button"
                      aria-label={t("复制路径")}
                      title={t("复制路径")}
                      onClick={() => void copyResultPath(path)}
                      className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      {copiedPath === path ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={t("在文件夹显示")}
                      title={t("在文件夹显示")}
                      onClick={() => {
                        void invoke("reveal_path", {
                          path: absolutePath(path),
                        }).catch(() => {});
                      }}
                      className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : platform.workspaceFiles ? (
        <WorkspaceTree
          root={workspace}
          listDir={listDir}
          onOpenFile={(path) => openFile(path)}
        />
      ) : (
        <p className="p-3 text-xs text-muted-foreground">{t("文件树仅桌面端可用")}</p>
      )}
    </div>
  );
}
