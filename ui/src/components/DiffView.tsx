import { useState } from "react";
import { Check, Copy } from "lucide-react";
import type { DiffFile } from "../acp/transcript";
import { useT } from "../i18n";
import { computeLineDiff } from "../diff/lines";
import {
  setWrapLinesEnabled,
  useWrapLinesEnabled,
} from "../preferences";

export function DiffView({ path, oldText, newText }: DiffFile) {
  const t = useT();
  const { lines, truncated } = computeLineDiff(oldText, newText);
  const additions = lines.filter((line) => line.kind === "add").length;
  const removals = lines.filter((line) => line.kind === "remove").length;
  const wrap = useWrapLinesEnabled();
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [diffCopied, setDiffCopied] = useState(false);

  async function copyPath() {
    try {
      await navigator.clipboard.writeText(path);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  async function copyDiff() {
    if (truncated) return;
    const text = lines
      .map(
        (line) =>
          `${line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "}${line.text}`,
      )
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setDiffCopied(true);
      window.setTimeout(() => setDiffCopied(false), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  return (
    <div className="mt-2 overflow-hidden rounded-md border border-border">
      <div className="flex items-center gap-2 border-b border-border bg-muted px-2 py-1 font-mono text-xs">
        <span className="min-w-0 flex-1 truncate" title={path}>
          {path}
        </span>
        {additions > 0 || removals > 0 ? (
          <span className="flex shrink-0 items-center gap-1 font-mono text-[11px]">
            {additions > 0 ? (
              <span className="text-emerald-600">+{additions}</span>
            ) : null}
            {removals > 0 ? (
              <span className="text-destructive">-{removals}</span>
            ) : null}
          </span>
        ) : null}
        <button
          type="button"
          aria-label={copied ? t("已复制") : t("复制路径")}
          onClick={() => void copyPath()}
          className="flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {copied ? t("已复制") : t("复制路径")}
        </button>
        <button
          type="button"
          aria-label={diffCopied ? t("已复制") : t("复制差异")}
          disabled={truncated}
          onClick={() => void copyDiff()}
          className="flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-40"
        >
          {diffCopied ? (
            <Check className="h-3 w-3" />
          ) : (
            <Copy className="h-3 w-3" />
          )}
          {diffCopied ? t("已复制") : t("复制差异")}
        </button>
        <button
          type="button"
          aria-label={t("自动换行")}
          aria-pressed={wrap}
          onClick={() => setWrapLinesEnabled(!wrap)}
          className={`shrink-0 rounded px-1 py-0.5 text-[11px] ${
            wrap ? "text-foreground" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {t("自动换行")}
        </button>
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="shrink-0 rounded px-1 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
        >
          {expanded ? t("收起") : t("显示全部")}
        </button>
      </div>
      {truncated ? (
        <p className="p-2 text-xs text-muted-foreground">{t("文件过大，仅显示路径")}</p>
      ) : (
        <div
          className={`overflow-auto p-2 font-mono text-xs ${
            expanded ? "" : "max-h-64"
          }`}
        >
          {lines.map((line, index) => (
            <div
              key={`${line.kind}-${index}-${line.text}`}
              className={
                line.kind === "add"
                  ? "text-emerald-600"
                  : line.kind === "remove"
                    ? "text-destructive"
                    : ""
              }
            >
              <span className="inline-block w-8 select-none text-right text-muted-foreground">
                {line.oldLine ?? ""}
              </span>
              <span className="inline-block w-8 select-none text-right text-muted-foreground">
                {line.newLine ?? ""}
              </span>
              <span className={wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre"}>
                {line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "}
                {line.text}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
