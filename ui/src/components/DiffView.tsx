import type { DiffFile } from "../acp/transcript";
import { useT } from "../i18n";
import { computeLineDiff } from "../diff/lines";

export function DiffView({ path, oldText, newText }: DiffFile) {
  const t = useT();
  const { lines, truncated } = computeLineDiff(oldText, newText);

  return (
    <div className="mt-2 overflow-hidden rounded-md border border-border">
      <div className="border-b border-border bg-muted px-2 py-1 font-mono text-xs">
        {path}
      </div>
      {truncated ? (
        <p className="p-2 text-xs text-muted-foreground">{t("文件过大，仅显示路径")}</p>
      ) : (
        <div className="max-h-64 overflow-auto p-2 font-mono text-xs">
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
              <span className="whitespace-pre">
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
