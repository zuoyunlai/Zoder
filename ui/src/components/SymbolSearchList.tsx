import { REMOTE_UNAVAILABLE_TEXT, useT } from "../i18n";
import { symbolKindLabel, type WorkspaceSymbol } from "../symbols";
import { useAppStore } from "../state/store";

export interface SymbolSearchListProps {
  symbols: WorkspaceSymbol[];
  onOpen: (symbol: WorkspaceSymbol) => void;
}

export function SymbolSearchList({
  symbols,
  onOpen,
}: SymbolSearchListProps) {
  const t = useT();
  const workspaceScope = useAppStore((state) => state.workspaceScope);
  const isRemote = workspaceScope === "remote";

  if (isRemote) {
    return (
      <div className="px-2 py-3 text-center">
        <p role="status" className="text-xs text-muted-foreground">
          {t(REMOTE_UNAVAILABLE_TEXT)}
        </p>
      </div>
    );
  }

  if (symbols.length === 0) {
    return (
      <p className="px-2 py-1 text-xs text-muted-foreground">
        {t("没有匹配的符号")}
      </p>
    );
  }

  return (
    <ul>
      {symbols.map((symbol, index) => {
        const key = `${symbol.file}:${symbol.line}:${symbol.name}:${index}`;
        return (
          <li key={key} className="rounded hover:bg-accent">
            <button
              type="button"
              onClick={() => onOpen(symbol)}
              title={`${symbol.file}:${symbol.line}`}
              className="w-full px-2 py-1 text-left"
            >
              <span className="block truncate text-xs font-medium">
                {symbol.name}
              </span>
              <span className="block truncate font-mono text-[11px] text-muted-foreground">
                {symbol.file}:{symbol.line} ·{" "}
                {t(symbolKindLabel(symbol.kind))}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
