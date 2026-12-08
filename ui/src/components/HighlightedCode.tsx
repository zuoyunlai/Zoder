import type { ThemedToken } from "shiki";
import { tokenStyle, useHighlightedTokens } from "../highlight";

export function HighlightedCode({
  code,
  language,
  className,
}: {
  code: string;
  language?: string | null;
  className?: string;
}) {
  const tokens = useHighlightedTokens(code, language);
  if (!tokens) {
    return <code className={className}>{code}</code>;
  }
  return (
    <code className={`${className ?? ""} shiki-code`}>
      {tokens.map((line, lineIndex) => (
        <span key={lineIndex} className="shiki-line">
          {line.length === 0
            ? "​"
            : line.map((token, tokenIndex) => (
                <span
                  key={tokenIndex}
                  className="shiki-token"
                  style={tokenStyle(token)}
                >
                  {token.content}
                </span>
              ))}
          {lineIndex < tokens.length - 1 ? "\n" : null}
        </span>
      ))}
    </code>
  );
}

export function TokenLine({
  tokens,
  fallback,
}: {
  tokens?: ThemedToken[];
  fallback: string;
}) {
  if (!tokens) return <>{fallback || " "}</>;
  return (
    <>
      {tokens.length === 0
        ? "​"
        : tokens.map((token, index) => (
            <span key={index} className="shiki-token" style={tokenStyle(token)}>
              {token.content}
            </span>
          ))}
    </>
  );
}
