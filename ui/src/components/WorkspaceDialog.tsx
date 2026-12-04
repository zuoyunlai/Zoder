import { useEffect, useRef, useState } from "react";

export interface WorkspaceDialogProps {
  open: boolean;
  initialPath: string;
  mode?: "select" | "create";
  onClose: () => void;
  onSubmit: (path: string, create: boolean) => Promise<void>;
}

export function WorkspaceDialog({
  open,
  initialPath,
  mode = "select",
  onClose,
  onSubmit,
}: WorkspaceDialogProps) {
  const [path, setPath] = useState(initialPath);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const create = mode === "create";

  useEffect(() => {
    if (!open) return;
    setPath(initialPath);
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
          {create ? "新建项目" : "选择项目"}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {create
            ? "输入要创建的项目目录路径，不存在时会自动创建。"
            : "输入工作区目录的完整路径。"}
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
            {busy ? (create ? "创建中…" : "检查中…") : create ? "创建" : "确定"}
          </button>
        </div>
      </section>
    </div>
  );
}
