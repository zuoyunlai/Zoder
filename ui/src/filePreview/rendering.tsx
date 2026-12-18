import type { ReactNode } from "react";
import type { ThemedToken } from "shiki";
import { tokenStyle } from "../highlight";
import { TokenLine } from "../components/HighlightedCode";

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function renderLine(
  line: string,
  starts: number[],
  matchBase: number,
  findNeedle: string,
  currentMatch: number,
): ReactNode {
  if (!findNeedle || starts.length === 0) return line || " ";
  const parts: ReactNode[] = [];
  let cursor = 0;
  starts.forEach((start, occurrence) => {
    if (start > cursor) parts.push(line.slice(cursor, start));
    const active = matchBase + occurrence === currentMatch;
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

export function renderTokenLine(
  tokens: ThemedToken[],
  line: string,
  starts: number[],
  matchBase: number,
  findNeedle: string,
  currentMatch: number,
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
        const active = matchBase + matchIndex === currentMatch;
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
