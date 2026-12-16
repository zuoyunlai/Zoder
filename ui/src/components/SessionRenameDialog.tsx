import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";

export interface SessionRenameDialogProps {
  open: boolean;
  initialTitle: string;
  heading?: string;
  label?: string;
  emptyError?: string;
  onClose: () => void;
  onSubmit: (title: string) => Promise<void>;
}

export function SessionRenameDialog({
  open,
  initialTitle,
  heading,
  label,
  emptyError,
  onClose,
  onSubmit,
}: SessionRenameDialogProps) {
  const t = useT();
  const [title, setTitle] = useState(initialTitle);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useShortcutScope("dialog", {
    onEscape: onClose,
    isEnabled: () => open,
  });

  useEffect(() => {
    if (!open) return;
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    inputRef.current?.focus();
    inputRef.current?.select();
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      opener?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setTitle(initialTitle);
    setError(null);
    setBusy(false);
  }, [open, initialTitle]);

  if (!open) return null;

  const trimmed = title.trim();
  const unchanged = trimmed !== "" && trimmed === initialTitle.trim();

  async function submit() {
    const value = title.trim();
    if (!value) {
      setError(t(emptyError ?? "请输入会话名称"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value);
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
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="session-rename-title"
        className="app-dialog w-full max-w-sm rounded-2xl p-6"
      >
        <h2 id="session-rename-title" className="text-lg font-semibold">
          {t(heading ?? "重命名会话")}
        </h2>
        <label
          htmlFor="session-title"
          className="mt-4 block text-sm font-medium"
        >
          {t(label ?? "会话名称")}
        </label>
        <input
          id="session-title"
          ref={inputRef}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") void submit();
          }}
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
            {t("取消")}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || unchanged}
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            {busy ? t("保存中…") : t("保存")}
          </button>
        </div>
      </section>
    </div>
  );
}
