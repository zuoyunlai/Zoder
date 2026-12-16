import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getPlatformCapabilities } from "../platform/policy";
import { useT } from "../i18n";
import { workspaceName } from "../workspace";
import { createVersionedStorage } from "../settings/schema";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";

const RECENT_PROJECTS_KEY = "zoder.recentProjects";
const MAX_RECENT_PROJECTS = 5;

function parseRecentProjects(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((item): item is string => typeof item === "string" && !!item)
    .slice(0, MAX_RECENT_PROJECTS);
}

const recentProjectsStorage = createVersionedStorage({
  key: RECENT_PROJECTS_KEY,
  version: 1,
  empty: () => [],
  parse: parseRecentProjects,
});

function loadRecentProjects(): string[] {
  return recentProjectsStorage.load();
}

function rememberRecentProject(path: string): string[] {
  const next = [
    path,
    ...loadRecentProjects().filter((item) => item !== path),
  ].slice(0, MAX_RECENT_PROJECTS);
  recentProjectsStorage.save(next);
  return next;
}

export interface NewProjectDialogProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string, path: string) => Promise<void>;
}

export function NewProjectDialog({
  open,
  onClose,
  onSubmit,
}: NewProjectDialogProps) {
  const t = useT();
  const platform = getPlatformCapabilities();
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const nameRef = useRef<HTMLInputElement | null>(null);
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
    setName("");
    setPath("");
    setNameEdited(false);
    setError(null);
    setBusy(false);
    setRecent(loadRecentProjects());
    nameRef.current?.focus();
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      opener?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  async function submit() {
    const trimmedPath = path.trim();
    const trimmedName = name.trim() || workspaceName(trimmedPath);
    if (!trimmedPath) {
      setError(t("请输入工作区目录"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(trimmedName, trimmedPath);
      setRecent(rememberRecentProject(trimmedPath));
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
        aria-labelledby="new-project-title"
        className="app-dialog w-full max-w-md rounded-2xl p-6"
      >
        <h2 id="new-project-title" className="text-lg font-semibold">
          {t("新建工作区")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("为工作区起一个名称，并选择或输入工作区目录；目录不存在时会自动创建。")}
        </p>

        <label
          htmlFor="project-name"
          className="mt-4 block text-sm font-medium"
        >
          {t("工作区名称")}
        </label>
        <input
          id="project-name"
          ref={nameRef}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setNameEdited(true);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") void submit();
          }}
          placeholder={t("我的应用")}
          className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm"
        />

        <label
          htmlFor="project-path"
          className="mt-4 block text-sm font-medium"
        >
          {t("工作区目录")}
        </label>
        <div className="mt-1 flex gap-2">
        <input
          id="project-path"
          value={path}
          onChange={(event) => {
            const value = event.target.value;
            setPath(value);
            if (!nameEdited && value.trim()) {
              setName(workspaceName(value.trim()));
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit();
          }}
          placeholder={t("例如 G:\\projects\\my-app")}
          className="w-full rounded-md border border-input bg-background p-2 text-sm"
        />
        <button
          type="button"
          disabled={!platform.workspaceFiles}
          onClick={() => {
            void (async () => {
              try {
                const picked = await invoke<string | null>(
                  "pick_workspace_folder",
                );
                if (!picked) return;
                setPath(picked);
                if (!nameEdited) setName(workspaceName(picked));
              } catch (pickError) {
                setError(
                  pickError instanceof Error
                    ? pickError.message
                    : String(pickError),
                );
              }
            })();
          }}
          className="shrink-0 rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50"
        >
          {t("选择目录…")}
        </button>
        </div>

        {recent.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">
              {t("最近使用：")}
            </span>
            {recent.map((item) => (
              <button
                key={item}
                type="button"
                title={item}
                onClick={() => {
                  setPath(item);
                  if (!nameEdited) setName(workspaceName(item));
                }}
                className="max-w-56 truncate rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground"
              >
                {item}
              </button>
            ))}
          </div>
        ) : null}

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
            disabled={busy}
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
          >
            {busy ? t("创建中…") : t("创建工作区")}
          </button>
        </div>
      </section>
    </div>
  );
}
