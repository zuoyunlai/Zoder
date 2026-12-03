export interface FilePreviewProps {
  path: string;
  content: string;
  onClose: () => void;
}

const MAX_PREVIEW_LINES = 500;

export function FilePreview({ path, content, onClose }: FilePreviewProps) {
  const allLines = content.split("\n");
  const visible = allLines.slice(0, MAX_PREVIEW_LINES).join("\n");
  const clipped = allLines.length > MAX_PREVIEW_LINES;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-sm">
        <span className="truncate" title={path}>
          {path}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded-md border border-border px-2 py-0.5"
        >
          关闭
        </button>
      </div>
      <pre className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs">
        {visible}
      </pre>
      {clipped ? (
        <p className="border-t border-border px-3 py-1 text-xs text-muted-foreground">
          仅显示前 500 行
        </p>
      ) : null}
    </div>
  );
}
