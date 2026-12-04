import { useEffect, useRef, useState } from "react";

export interface WorkspaceDialogProps {
  open: boolean;
  initialPath: string;
  onClose: () => void;
  onSubmit: (path: string, create: boolean) => Promise<void>;
}

export function WorkspaceDialog({
  open,
  initialPath,
  onClose,
  onSubmit,
}: WorkspaceDialogProps) {
  const [path, setPath] = useState(initialPath);
  const [create, setCreate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setPath(initialPath);
    setCreate(false);
    setError(null);
    setBusy(false);
    inputRef.current?.focus();
  }, [open, initialPath]);

  if (!open) return null;

  async function submit() {
    const value = path.trim();
    if (!value) {
      setError("请输入工作区路径");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value, create);
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : String(submitError),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="workspace-dialog-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
        className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xl"
      >
        <h2 id="workspace-dialog-title" className="text-lg font-semibold">
          选择项目
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          输入工作区目录的完整路径。
        </p>
        <label
          htmlFor="workspace-path"
          className="mt-4 block text-sm font-medium"
        >
          工作区路径
        </label>
        <input
          id="workspace-path"
          ref={inputRef}
          value={path}
          onChange={(event) => setPath(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit();
          }}
          placeholder="例如 G:\rustcode"
          className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
        />
        <label className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={create}
            onChange={(event) => setCreate(event.target.checked)}
          />
          目录不存在时创建（新建项目）
        </label>
        {error ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy}
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            {busy ? "检查中…" : "确定"}
          </button>
        </div>
      </section>
    </div>
  );
}
