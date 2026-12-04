import { ArrowLeft, Folder, PanelRightClose } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import type { DirEntry } from "../workspace";
import { FilePreview } from "./FilePreview";
import { WorkspaceTree } from "./WorkspaceTree";

export interface RightPanelProps {
  workspace: string;
  listDir: (relative: string) => Promise<DirEntry[]>;
  selectedFile: string | null;
  fileContent: string | null;
  fileError: string | null;
  onOpenFile: (path: string) => void;
  onCloseFile: () => void;
  onClosePanel: () => void;
  onSaveFile?: (content: string) => Promise<void>;
  desktop: boolean;
}

export function RightPanel({
  workspace,
  listDir,
  selectedFile,
  fileContent,
  fileError,
  onOpenFile,
  onCloseFile,
  onClosePanel,
  onSaveFile,
  desktop,
}: RightPanelProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <span className="flex items-center gap-2 text-sm font-semibold">
          <Folder className="h-4 w-4 text-muted-foreground" />
          文件
        </span>
        <div className="flex items-center gap-1">
          {selectedFile ? (
            <button
              type="button"
              onClick={onCloseFile}
              aria-label="返回文件列表"
              title="返回文件列表"
              className="rounded p-1 text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClosePanel}
            aria-label={desktop ? "收起文件面板" : "关闭文件面板"}
            title={desktop ? "收起文件面板" : "关闭文件面板"}
            className="rounded p-1 text-muted-foreground hover:text-foreground"
          >
            <PanelRightClose className="h-4 w-4" />
          </button>
        </div>
      </div>

      {selectedFile ? (
        fileError ? (
          <p className="p-3 text-sm text-destructive">{fileError}</p>
        ) : fileContent !== null ? (
          <FilePreview
            path={selectedFile}
            content={fileContent}
            onClose={onCloseFile}
            onSave={onSaveFile}
          />
        ) : (
          <p className="p-3 text-xs text-muted-foreground">加载中…</p>
        )
      ) : isTauri() ? (
        <WorkspaceTree
          root={workspace}
          listDir={listDir}
          onOpenFile={onOpenFile}
        />
      ) : (
        <p className="p-3 text-xs text-muted-foreground">项目树仅桌面端可用</p>
      )}
    </div>
  );
}
