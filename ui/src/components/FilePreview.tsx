import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ThemedToken } from "shiki";
import { Check, Copy, ExternalLink, FolderOpen, Search } from "lucide-react";
import { REMOTE_UNAVAILABLE_TEXT, useT } from "../i18n";
import { languageFromPath, tokenStyle, useHighlightedTokens } from "../highlight";
import {
  setLineNumbersEnabled,
  setWrapLinesEnabled,
  useLineNumbersEnabled,
  useWrapLinesEnabled,
} from "../preferences";
import { MarkdownMessage } from "./MarkdownMessage";
import { HighlightedCode, TokenLine } from "./HighlightedCode";
import type { FileMeta } from "../filePreview/registry";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";
import { useAppStore } from "../state/store";

export interface FileSelection {
  text: string;
  startLine: number;
  endLine: number;
}

export interface FilePreviewProps {
  path: string;
  content: string;
  image?: string | null;
  url?: string | null;
  meta?: FileMeta | null;
  markdownPreview?: boolean;
  workspace?: string;
  initialLine?: number;
  onClose: () => void;
  onSave?: (content: string) => Promise<void>;
  onAttachSelection?: (selection: FileSelection) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

const MAX_PREVIEW_LINES = 500;

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function FilePreview({
  path,
  content,
  image,
  url,
  meta,
  markdownPreview,
  workspace,
  initialLine,
  onClose,
  onSave,
  onAttachSelection,
  onDirtyChange,
}: FilePreviewProps) {
  const t = useT();
  const workspaceScope = useAppStore((state) => state.workspaceScope);
  const isRemote = workspaceScope === "remote";
  const lineNumbers = useLineNumbersEnabled();
  const wrapLines = useWrapLinesEnabled();
  const [editing, setEditing] = useState(false);
  const [preview, setPreview] = useState(false);
  const [draft, setDraft] = useState(content);
  const [usesCrlf, setUsesCrlf] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [pathCopied, setPathCopied] = useState(false);
  const [contentCopied, setContentCopied] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [activeMatch, setActiveMatch] = useState(0);
  const [jumpLine, setJumpLine] = useState<number | null>(null);
  const [jumpInput, setJumpInput] = useState("");
  const [zoomed, setZoomed] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [pendingSelection, setPendingSelection] =
    useState<FileSelection | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const markdownRef = useRef<HTMLDivElement | null>(null);
  const plainRef = useRef<HTMLPreElement | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const targetLine = jumpLine ?? initialLine ?? undefined;

  const isMarkdown = markdownPreview ?? false;
  const dirty = editing && draft !== content;
  const dirtyNotified = useRef(false);

  useEffect(() => {
    if (dirty === dirtyNotified.current) return;
    dirtyNotified.current = dirty;
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    setJumpLine(null);
  }, [initialLine]);

  useEffect(() => {
    setEditing(false);
    setPreview(false);
    setError(null);
    setSaved(false);
    setShowAll(false);
    setFindOpen(false);
    setFindQuery("");
    setActiveMatch(0);
    setJumpLine(null);
    setJumpInput("");
    setZoomed(false);
    setImageError(false);
    setPendingSelection(null);
  }, [path]);

  useEffect(() => {
    setImageError(false);
  }, [image]);

  // Escape leaves the zoom overlay through the dispatcher; the find box and the
  // editing textarea keep their own local Escape handling (they preventDefault).
  useShortcutScope("dialog", {
    onEscape: () => setZoomed(false),
    isEnabled: () => zoomed,
  });

  useEffect(() => {
    if (editing) editorRef.current?.focus();
  }, [editing]);

  useEffect(() => {
    if (targetLine && targetLine > MAX_PREVIEW_LINES) setShowAll(true);
  }, [targetLine, path]);

  useEffect(() => {
    if (!targetLine) return;
    const container = previewRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(
      `[data-line="${targetLine}"]`,
    );
    target?.scrollIntoView?.({ block: "center" });
  }, [targetLine, path, showAll, content, lineNumbers]);

  function stepMatch(delta: number) {
    if (totalMatches === 0) return;
    setActiveMatch((current) => (current + delta + totalMatches) % totalMatches);
  }

  function renderLine(line: string, lineIndex: number): ReactNode {
    const starts = matchStarts[lineIndex] ?? [];
    if (!findNeedle || starts.length === 0) return line || " ";
    const parts: ReactNode[] = [];
    let cursor = 0;
    starts.forEach((start, occurrence) => {
      if (start > cursor) parts.push(line.slice(cursor, start));
      const active = matchOffsets[lineIndex] + occurrence === currentMatch;
      parts.push(
        <mark
          key={`${start}-${occurrence}`}
          data-find-active={active ? "true" : undefined}
          className={
            active
              ? "rounded bg-amber-400 text-foreground"
              : "rounded bg-amber-500/30"
          }
        >
          {line.slice(start, start + findNeedle.length)}
        </mark>,
      );
      cursor = start + findNeedle.length;
    });
    if (cursor < line.length) parts.push(line.slice(cursor));
    return parts;
  }

  function renderTokenLine(
    tokens: ThemedToken[],
    lineIndex: number,
    line: string,
    starts: number[],
  ): ReactNode {
    if (starts.length === 0) return <TokenLine tokens={tokens} fallback={line} />;
    const elements: ReactNode[] = [];
    let lineOffset = 0;
    tokens.forEach((token, tokenIndex) => {
      const content = token.content;
      const segments: ReactNode[] = [];
      let position = 0;
      while (position < content.length) {
        const absolute = lineOffset + position;
        const matchIndex = starts.findIndex(
          (start) => absolute >= start && absolute < start + findNeedle.length,
        );
        if (matchIndex >= 0) {
          const end = starts[matchIndex] + findNeedle.length;
          const take = Math.min(content.length - position, end - absolute);
          const active =
            matchOffsets[lineIndex] + matchIndex === currentMatch;
          segments.push(
            <mark
              key={`${position}-${matchIndex}`}
              data-find-active={active ? "true" : undefined}
              className={
                active
                  ? "rounded bg-amber-400 text-foreground"
                  : "rounded bg-amber-500/30"
              }
            >
              {content.slice(position, position + take)}
            </mark>,
          );
          position += take;
        } else {
          const next = starts.find((start) => start > absolute);
          const take = next
            ? Math.min(content.length - position, next - absolute)
            : content.length - position;
          segments.push(content.slice(position, position + take));
          position += take;
        }
      }
      elements.push(
        <span
          key={tokenIndex}
          className="shiki-token"
          style={tokenStyle(token)}
        >
          {segments}
        </span>,
      );
      lineOffset += content.length;
    });
    return elements;
  }

  const allLines = content.split("\n");
  const visible = showAll
    ? content
    : allLines.slice(0, MAX_PREVIEW_LINES).join("\n");
  const visibleLines = visible.split("\n");
  const codeLanguage = languageFromPath(path);
  const tokenRows = useHighlightedTokens(visible, codeLanguage);
  const findNeedle = findQuery.trim().toLowerCase();
  const findStartsFor = (line: string) => {
    if (!findNeedle) return [];
    const lower = line.toLowerCase();
    const starts: number[] = [];
    let from = 0;
    while (from <= lower.length - findNeedle.length) {
      const index = lower.indexOf(findNeedle, from);
      if (index === -1) break;
      starts.push(index);
      from = index + findNeedle.length;
    }
    return starts;
  };
  const allMatchStarts = findNeedle ? allLines.map(findStartsFor) : [];
  const matchStarts = findNeedle
    ? allMatchStarts.slice(0, visibleLines.length)
    : [];
  const matchCounts = allMatchStarts.map((starts) => starts.length);
  const totalMatches = matchCounts.reduce((sum, count) => sum + count, 0);
  const matchOffsets: number[] = [];
  {
    let running = 0;
    for (const count of matchCounts) {
      matchOffsets.push(running);
      running += count;
    }
  }
  const currentMatch = totalMatches
    ? ((activeMatch % totalMatches) + totalMatches) % totalMatches
    : 0;
  let activeMatchLine = 0;
  if (totalMatches > 0) {
    let remaining = currentMatch;
    for (let index = 0; index < matchCounts.length; index += 1) {
      if (remaining < matchCounts[index]) {
        activeMatchLine = index;
        break;
      }
      remaining -= matchCounts[index];
    }
  }

  useEffect(() => {
    if (!findOpen || totalMatches === 0) return;
    if (!showAll && activeMatchLine >= visibleLines.length) {
      setShowAll(true);
      return;
    }
    previewRef.current
      ?.querySelector<HTMLElement>('mark[data-find-active="true"]')
      ?.scrollIntoView?.({ block: "center" });
  }, [
    findOpen,
    currentMatch,
    findNeedle,
    totalMatches,
    visible,
    showAll,
    activeMatchLine,
    visibleLines.length,
  ]);
  const clipped = allLines.length > MAX_PREVIEW_LINES;
  const bytes = new TextEncoder().encode(content).length;
  const sizeLabel = formatBytes(bytes);

  // A remote selection path is already the absolute, backend-confined path, so it is
  // its own "full path"; the UI must not join prefixes of its own (SC-003).
  const fullPath = isRemote
    ? path
    : workspace
      ? `${workspace.replace(/[\/]+$/, "")}${workspace.includes("\\") ? "\\" : "/"}${path}`
      : path;

  async function copyPath() {
    try {
      await navigator.clipboard.writeText(fullPath);
      setPathCopied(true);
      window.setTimeout(() => setPathCopied(false), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  async function copyContent() {
    try {
      await navigator.clipboard.writeText(content);
      setContentCopied(true);
      window.setTimeout(() => setContentCopied(false), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  const locationActions = (
    <>
      <button
        type="button"
        aria-label={pathCopied ? t("已复制") : t("复制路径")}
        onClick={() => void copyPath()}
        className="flex items-center gap-1 rounded-md border border-border px-2 py-0.5"
      >
        {pathCopied ? (
          <Check className="h-3 w-3" />
        ) : (
          <Copy className="h-3 w-3" />
        )}
        {pathCopied ? t("已复制") : t("复制路径")}
      </button>
      {/* `open_path` and `reveal_path` hand the path to the local shell and are
          guarded by `require_local_scope` (workspace.rs:2147/2168): offering them for
          a remote path only produces a refusal, so they stay visible but disabled with
          the reason, like the tree's write entries. */}
      {workspace ? (
        <button
          type="button"
          aria-label={t("用系统默认程序打开")}
          title={isRemote ? t(REMOTE_UNAVAILABLE_TEXT) : t("用系统默认程序打开")}
          disabled={isRemote}
          onClick={() => void invoke("open_path", { path: fullPath })}
          className="rounded-md border border-border p-1 disabled:opacity-40"
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </button>
      ) : null}
      {workspace ? (
        <button
          type="button"
          aria-label={t("在文件夹显示")}
          title={isRemote ? t(REMOTE_UNAVAILABLE_TEXT) : undefined}
          disabled={isRemote}
          onClick={() => void invoke("reveal_path", { path: fullPath })}
          className="flex items-center gap-1 rounded-md border border-border px-2 py-0.5 disabled:opacity-40"
        >
          <FolderOpen className="h-3 w-3" />
          {t("在文件夹显示")}
        </button>
      ) : null}
    </>
  );

  function requestClose() {
    if (dirty && !window.confirm(t("放弃未保存的修改？"))) return;
    onClose();
  }

  function startEditing() {
    setDraft(content);
    setUsesCrlf(content.includes("\r\n"));
    setEditing(true);
    setPreview(false);
    setError(null);
    setSaved(false);
  }

  function cancelEditing() {
    if (dirty && !window.confirm(t("放弃未保存的修改？"))) return;
    setEditing(false);
    setError(null);
  }

  async function save() {
    if (!onSave) return;
    setSaving(true);
    setError(null);
    try {
      const payload = usesCrlf ? draft.replace(/\r?\n/g, "\r\n") : draft;
      await onSave(payload);
      setEditing(false);
      setSaved(true);
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : String(saveError),
      );
    } finally {
      setSaving(false);
    }
  }

  function jumpToLine() {
    const number = Number(jumpInput);
    if (!Number.isFinite(number) || number < 1) return;
    setJumpLine(Math.min(Math.floor(number), allLines.length));
  }

  function lineFromPosition(
    container: HTMLElement,
    node: Node,
    offset: number,
  ): number {
    const element =
      node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element);
    const line = element?.closest<HTMLElement>("[data-line]");
    if (line) {
      const value = Number(line.dataset.line);
      if (Number.isFinite(value)) return value;
    }
    const range = document.createRange();
    range.selectNodeContents(container);
    try {
      range.setEnd(node, offset);
    } catch {
      return 1;
    }
    return range.toString().split("\n").length;
  }

  function captureReadSelection(container: HTMLElement | null) {
    if (!onAttachSelection || !container) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      setPendingSelection(null);
      return;
    }
    const text = selection.toString();
    if (!text.trim()) {
      setPendingSelection(null);
      return;
    }
    const range = selection.getRangeAt(0);
    if (!container.contains(range.commonAncestorContainer)) return;
    setPendingSelection({
      text,
      startLine: lineFromPosition(
        container,
        range.startContainer,
        range.startOffset,
      ),
      endLine: lineFromPosition(
        container,
        range.endContainer,
        range.endOffset,
      ),
    });
  }

  function captureEditorSelection() {
    const editor = editorRef.current;
    if (!onAttachSelection || !editor) return;
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    const text = draft.slice(start, end);
    if (start === end || !text.trim()) {
      setPendingSelection(null);
      return;
    }
    setPendingSelection({
      text,
      startLine: draft.slice(0, start).split("\n").length,
      endLine: draft.slice(0, end).split("\n").length,
    });
  }

  if (image) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-sm">
          <span className="min-w-0 truncate" title={path}>
            {path}
          </span>
          <span className="flex shrink-0 items-center gap-1">
            {locationActions}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-border px-2 py-0.5"
            >
              {t("关闭")}
            </button>
          </span>
        </div>
        <div className="app-scroll flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/30 p-4">
          {imageError ? (
            <div className="flex max-w-md flex-col items-center gap-3 text-center">
              <p role="alert" className="text-sm text-muted-foreground">
                {t("无法显示该图片，当前 WebView 可能不支持该格式。")}
              </p>
            </div>
          ) : (
            <button
              type="button"
              aria-label={t("预览")}
              onClick={() => setZoomed(true)}
              className="cursor-zoom-in"
            >
              <img
                src={image}
                alt={path}
                onError={() => setImageError(true)}
                className="max-h-full max-w-full object-contain"
              />
            </button>
          )}
        </div>
        {zoomed && !imageError ? (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={path}
            onClick={() => setZoomed(false)}
            className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-6"
          >
            <img
              src={image}
              alt={path}
              className="max-h-full max-w-full object-contain"
            />
            <button
              type="button"
              aria-label={t("关闭")}
              onClick={(event) => {
                event.stopPropagation();
                setZoomed(false);
              }}
              className="absolute right-5 top-5 rounded-md border border-white/30 px-3 py-1 text-sm text-white"
            >
              ×
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  if (meta?.kind === "html") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-sm">
          <span className="min-w-0 truncate" title={path}>
            {path}
          </span>
          <span className="flex shrink-0 items-center gap-1">
            {locationActions}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-border px-2 py-0.5"
            >
              {t("关闭")}
            </button>
          </span>
        </div>
        {url ? (
          <iframe
            title={path}
            src={url}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            className="min-h-0 w-full flex-1 border-0 bg-white"
          />
        ) : (
          <p className="p-3 text-xs text-muted-foreground">
            {t("正在准备预览…")}
          </p>
        )}
      </div>
    );
  }

  if (meta?.kind === "pdf" || meta?.kind === "audio" || meta?.kind === "video") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-sm">
          <span className="min-w-0">
            <span className="block truncate" title={path}>
              {path}
            </span>
            <span className="block text-[11px] text-muted-foreground">
              {meta.mime} · {formatBytes(meta.size)}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1">
            {locationActions}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-border px-2 py-0.5"
            >
              {t("关闭")}
            </button>
          </span>
        </div>
        {url ? (
          meta.kind === "pdf" ? (
            <iframe
              title={path}
              src={url}
              referrerPolicy="no-referrer"
              className="min-h-0 w-full flex-1 border-0 bg-white"
            />
          ) : meta.kind === "audio" ? (
            <div className="flex min-h-0 flex-1 items-center justify-center p-6">
              <audio controls src={url} className="w-full max-w-xl" />
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 items-center justify-center bg-muted/30 p-4">
              <video
                controls
                src={url}
                className="max-h-full max-w-full rounded"
              />
            </div>
          )
        ) : (
          <p className="p-3 text-xs text-muted-foreground">
            {t("正在准备预览…")}
          </p>
        )}
      </div>
    );
  }

  if (meta?.kind === "binary") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-sm">
          <span className="min-w-0 truncate" title={path}>
            {path}
          </span>
          <span className="flex shrink-0 items-center gap-1">
            {locationActions}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-border px-2 py-0.5"
            >
              {t("关闭")}
            </button>
          </span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-sm text-muted-foreground">
            {t("暂不支持预览此文件类型。")}
          </p>
          {isRemote ? (
            // FR-007 asks for metadata only: the remote commands read text and never
            // transfer bytes, so this is the image / pdf / media case.
            <p className="text-xs text-muted-foreground">
              {t("远程工作区只读取文本内容，此处仅显示元信息。")}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {meta.mime} · {formatBytes(meta.size)}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-sm">
        <span className="min-w-0">
          <span className="block truncate" title={path}>
            {path}
          </span>
          <span className="block text-[11px] text-muted-foreground">
            {t("{count} 行", { count: allLines.length })} · {sizeLabel}
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {pendingSelection && onAttachSelection ? (
            <button
              type="button"
              aria-label={t("添加选区")}
              onClick={() => {
                const selection = pendingSelection;
                setPendingSelection(null);
                window.getSelection()?.removeAllRanges();
                onAttachSelection(selection);
              }}
              className="rounded-md border border-border px-2 py-0.5"
            >
              {t("添加选区")}
            </button>
          ) : null}
          {editing ? (
            <>
              {dirty ? (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                  {t("未保存")}
                </span>
              ) : null}
              <button
                type="button"
                onClick={cancelEditing}
                disabled={saving}
                className="rounded-md border border-border px-2 py-0.5"
              >
                {t("取消")}
              </button>
              <button
                type="button"
                onClick={() => void save()}
                disabled={saving}
                className="rounded-md bg-primary px-2 py-0.5 text-primary-foreground disabled:opacity-50"
              >
                {saving ? t("保存中…") : t("保存")}
              </button>
            </>
          ) : (
            <>
              <input
                aria-label={t("跳转到行")}
                value={jumpInput}
                onChange={(event) =>
                  setJumpInput(event.target.value.replace(/[^\d]/g, ""))
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    jumpToLine();
                  }
                }}
                placeholder={t("行号")}
                inputMode="numeric"
                className="w-14 rounded-md border border-input bg-background px-1.5 py-0.5 text-center text-xs"
              />
              {!(preview && isMarkdown) ? (
                <button
                  type="button"
                  aria-label={t("在文件中查找")}
                  aria-pressed={findOpen}
                  title={t("在文件中查找")}
                  onClick={() => setFindOpen((value) => !value)}
                  className={`rounded-md border px-1.5 py-0.5 ${
                    findOpen
                      ? "border-primary/50 bg-primary/10 text-foreground"
                      : "border-border"
                  }`}
                >
                  <Search className="h-3.5 w-3.5" />
                </button>
              ) : null}
              <button
                type="button"
                aria-label={t("行号")}
                aria-pressed={lineNumbers}
                onClick={() => setLineNumbersEnabled(!lineNumbers)}
                className={`rounded-md border px-2 py-0.5 ${
                  lineNumbers
                    ? "border-primary/50 bg-primary/10 text-foreground"
                    : "border-border"
                }`}
              >
                {t("行号")}
              </button>
              <button
                type="button"
                aria-label={t("自动换行")}
                aria-pressed={wrapLines}
                onClick={() => setWrapLinesEnabled(!wrapLines)}
                className={`rounded-md border px-2 py-0.5 ${
                  wrapLines
                    ? "border-primary/50 bg-primary/10 text-foreground"
                    : "border-border"
                }`}
              >
                {t("自动换行")}
              </button>
              <button
                type="button"
                aria-label={contentCopied ? t("已复制") : t("复制内容")}
                onClick={() => void copyContent()}
                className="flex items-center gap-1 rounded-md border border-border px-2 py-0.5"
              >
                {contentCopied ? (
                  <Check className="h-3 w-3" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                {contentCopied ? t("已复制") : t("复制内容")}
              </button>
              {locationActions}
              {onSave ? (
                <button
                  type="button"
                  onClick={startEditing}
                  disabled={isRemote}
                  title={isRemote ? t(REMOTE_UNAVAILABLE_TEXT) : undefined}
                  className="rounded-md border border-border px-2 py-0.5 disabled:opacity-40"
                >
                  {t("编辑")}
                </button>
              ) : null}
              {isMarkdown ? (
                <button
                  type="button"
                  onClick={() => setPreview((previous) => !previous)}
                  className="rounded-md border border-border px-2 py-0.5"
                >
                  {preview ? t("原文") : t("预览")}
                </button>
              ) : null}
              <button
                type="button"
                onClick={requestClose}
                className="rounded-md border border-border px-2 py-0.5"
              >
                {t("关闭")}
              </button>
            </>
          )}
        </div>
      </div>

      {findOpen && !editing && !(preview && isMarkdown) ? (
        <div className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
          <input
            autoFocus
            aria-label={t("查找内容")}
            value={findQuery}
            onChange={(event) => {
              setFindQuery(event.target.value);
              setActiveMatch(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setFindOpen(false);
                return;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                stepMatch(event.shiftKey ? -1 : 1);
              }
            }}
            placeholder={t("查找内容")}
            className="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1"
          />
          <span className="shrink-0 text-muted-foreground">
            {totalMatches ? `${currentMatch + 1} / ${totalMatches}` : "0 / 0"}
          </span>
          <button
            type="button"
            aria-label={t("上一个")}
            onClick={() => stepMatch(-1)}
            disabled={totalMatches === 0}
            className="rounded-md border border-border px-1.5 py-0.5 disabled:opacity-40"
          >
            {t("上一个")}
          </button>
          <button
            type="button"
            aria-label={t("下一个")}
            onClick={() => stepMatch(1)}
            disabled={totalMatches === 0}
            className="rounded-md border border-border px-1.5 py-0.5 disabled:opacity-40"
          >
            {t("下一个")}
          </button>
          <button
            type="button"
            aria-label={t("关闭查找")}
            onClick={() => setFindOpen(false)}
            className="rounded-md border border-border px-1.5 py-0.5"
          >
            {t("关闭")}
          </button>
        </div>
      ) : null}

      {isRemote ? (
        // The blanket "此功能不可用" line used to sit here while remote browsing did not
        // exist. Now that a remote body renders, it would be false copy: what stays
        // unavailable is the write path, so say exactly that.
        <p role="status" className="px-3 py-1 text-xs text-muted-foreground">
          {t("远程文件为只读浏览，编辑与保存不可用")}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="px-3 py-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {saved && !editing ? (
        <p className="px-3 py-1 text-xs text-emerald-600 dark:text-emerald-400">
          {t("已保存")}
        </p>
      ) : null}

      {editing ? (
        <textarea
          ref={editorRef}
          aria-label={t("文件内容")}
          value={draft}
          // Disabling the "编辑" button is what keeps a remote session from entering
          // this branch at all; the textarea says so too, so a future entry point
          // cannot hand the user an editor whose saves the backend will refuse.
          readOnly={isRemote}
          onChange={(event) => setDraft(event.target.value)}
          onSelect={captureEditorSelection}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Tab") {
              event.preventDefault();
              const target = event.currentTarget;
              const start = target.selectionStart;
              const end = target.selectionEnd;
              setDraft(
                `${draft.slice(0, start)}  ${draft.slice(end)}`,
              );
              window.requestAnimationFrame(() => {
                target.selectionStart = start + 2;
                target.selectionEnd = start + 2;
              });
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              cancelEditing();
              return;
            }
            if (
              (event.ctrlKey || event.metaKey) &&
              event.key.toLowerCase() === "s"
            ) {
              event.preventDefault();
              if (!saving) void save();
            }
          }}
          className="min-h-0 flex-1 resize-none p-3 font-mono text-xs"
        />
      ) : preview && isMarkdown ? (
        <div
          ref={markdownRef}
          onMouseUp={() => captureReadSelection(markdownRef.current)}
          className="app-scroll min-h-0 flex-1 overflow-auto p-4"
        >
          <MarkdownMessage text={content} />
        </div>
      ) : lineNumbers || targetLine !== undefined || findOpen ? (
        <div
          ref={previewRef}
          className="app-scroll min-h-0 flex-1 overflow-auto py-3 font-mono text-xs"
          onMouseUp={() => captureReadSelection(previewRef.current)}
        >
          <div className={wrapLines ? "min-w-0" : "min-w-max"}>
            {visibleLines.map((line, index) => {
              const lineNumber = index + 1;
              const highlighted = lineNumber === targetLine;
              return (
                <div
                  key={index}
                  data-line={lineNumber}
                  className={`flex ${highlighted ? "bg-amber-500/15" : ""}`}
                >
                  {lineNumbers ? (
                    <span className="w-12 shrink-0 select-none pr-3 text-right text-muted-foreground/50">
                      {lineNumber}
                    </span>
                  ) : null}
                  <span
                    className={
                      wrapLines
                        ? "min-w-0 flex-1 whitespace-pre-wrap break-words pr-3"
                        : "flex-1 whitespace-pre pr-3"
                    }
                  >
                    {tokenRows?.[index]
                      ? renderTokenLine(
                          tokenRows[index],
                          index,
                          line,
                          matchStarts[index] ?? [],
                        )
                      : renderLine(line, index)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <pre
          ref={plainRef}
          onMouseUp={() => captureReadSelection(plainRef.current)}
          className={`app-scroll min-h-0 flex-1 overflow-auto p-3 font-mono text-xs ${
            wrapLines ? "whitespace-pre-wrap break-words" : "whitespace-pre"
          }`}
        >
          {tokenRows ? (
            <HighlightedCode code={visible} language={codeLanguage} />
          ) : (
            visible
          )}
        </pre>
      )}

      {!editing && !preview && clipped ? (
        <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-1 text-xs text-muted-foreground">
          <span>
            {showAll
              ? t("共 {count} 行", { count: allLines.length })
              : t("仅显示前 500 行")}
          </span>
          <button
            type="button"
            onClick={() => setShowAll((previous) => !previous)}
            className="rounded-md border border-border px-2 py-0.5 text-foreground"
          >
            {showAll ? t("收起") : t("显示全部")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
