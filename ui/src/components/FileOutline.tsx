import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useT } from "../i18n";
import { fileOutline, symbolKindLabel, type WorkspaceSymbol } from "../symbols";

export interface FileOutlineProps {
  workspace: string;
  path: string;
  onSelect: (line: number) => void;
}

export function FileOutline({
  workspace,
  path,
  onSelect,
}: FileOutlineProps) {
  const t = useT();
  const [symbols, setSymbols] = useState<WorkspaceSymbol[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setSymbols(null);
    setFailed(false);
    setOpen(true);
    void fileOutline(workspace, path)
      .then((found) => {
        if (!cancelled) setSymbols(found);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, path]);

  if (failed || (symbols !== null && symbols.length === 0)) return null;

  return (
    <div className="border-b border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-1.5 px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
      >
        {open ? (
          <ChevronDown className="h-3.5 w-3.5" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5" />
        )}
        <span className="font-medium">{t("大纲")}</span>
        {symbols ? (
          <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground">
            {symbols.length}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="max-h-48 overflow-auto">
          {symbols === null ? (
            <p className="px-3 py-1 text-[11px] text-muted-foreground">
              {t("加载中…")}
            </p>
          ) : (
            <ul className="pb-1">
              {symbols.map((symbol, index) => (
                <li key={`${symbol.kind}-${symbol.name}-${symbol.line}-${index}`}>
                  <button
                    type="button"
                    onClick={() => onSelect(symbol.line)}
                    title={symbol.signature}
                    className="flex w-full items-center gap-2 px-3 py-1 text-left text-xs hover:bg-muted"
                  >
                    <span className="w-8 shrink-0 text-right font-mono text-[10px] text-muted-foreground">
                      {symbol.line}
                    </span>
                    <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                      {t(symbolKindLabel(symbol.kind))}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {symbol.name}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
