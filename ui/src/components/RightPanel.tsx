import { useEffect, useState } from "react";
import { ArrowLeft, Folder, PanelRightClose, Search } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { useT } from "../i18n";
import type { DirEntry } from "../workspace";
import { FilePreview } from "./FilePreview";
import { WorkspaceTree } from "./WorkspaceTree";

export interface RightPanelProps {
  workspace: string;
  listDir: (relative: string) => Promise<DirEntry[]>;
  selectedFile: string | null;
  fileContent: string | null;
  fileImage?: string | null;
  fileError: string | null;
  onOpenFile: (path: string) => void;
  onCloseFile: () => void;
  onClosePanel: () => void;
  onSaveFile?: (content: string) => Promise<void>;
  onSearchFiles?: (query: string) => Promise<string[]>;
  desktop: boolean;
}

export function RightPanel({
  workspace,
  listDir,
  selectedFile,
  fileContent,
  fileImage,
  fileError,
  onOpenFile,
  onCloseFile,
  onClosePanel,
  onSaveFile,
  onSearchFiles,
  desktop,
}: RightPanelProps) {
  const t = useT();
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  useEffect(() => {
    const query = search.trim();
    if (!onSearchFiles || !query) {
      setResults([]);
      setSearching(false);
      setSearchError(null);
      return;
    }
    let cancelled = false;
    setSearching(true);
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
        if (!cancelled) setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [search, onSearchFiles]);

  const showSearch = Boolean(onSearchFiles) && !selectedFile;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <span className="flex items-center gap-2 text-sm font-semibold">
          <Folder className="h-4 w-4 text-muted-foreground" />
          {t("文件")}
        </span>
        <div className="flex items-center gap-1">
          {selectedFile ? (
            <button
              type="button"
              onClick={onCloseFile}
              aria-label={t("返回文件列表")}
              title={t("返回文件列表")}
              className="rounded p-1 text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClosePanel}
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
              placeholder={t("搜索文件")}
              aria-label={t("搜索文件")}
              className="w-full rounded-md border border-input bg-background py-1.5 pl-7 pr-2 text-sm"
            />
          </div>
        </div>
      ) : null}

      {selectedFile ? (
        fileError ? (
          <p className="p-3 text-sm text-destructive">{fileError}</p>
        ) : fileContent !== null || fileImage ? (
          <FilePreview
            path={selectedFile}
            content={fileContent ?? ""}
            image={fileImage}
            workspace={workspace}
            onClose={onCloseFile}
            onSave={onSaveFile}
          />
        ) : (
          <p className="p-3 text-xs text-muted-foreground">{t("加载中…")}</p>
        )
      ) : search.trim() ? (
        <div className="scrollbar-none min-h-0 flex-1 overflow-auto p-2 text-sm">
          {searching ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">{t("搜索中…")}</p>
          ) : searchError ? (
            <p role="alert" className="px-2 py-1 text-xs text-destructive">
              {searchError}
            </p>
          ) : results.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">
              {t("未找到文件")}
            </p>
          ) : (
            <ul>
              {results.map((path) => (
                <li key={path}>
                  <button
                    type="button"
                    onClick={() => onOpenFile(path)}
                    title={path}
                    className="block w-full truncate rounded px-2 py-1 text-left text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    {path}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : isTauri() ? (
        <WorkspaceTree
          root={workspace}
          listDir={listDir}
          onOpenFile={onOpenFile}
        />
      ) : (
        <p className="p-3 text-xs text-muted-foreground">{t("文件树仅桌面端可用")}</p>
      )}
    </div>
  );
}
