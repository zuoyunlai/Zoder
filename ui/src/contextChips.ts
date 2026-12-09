import type { DirEntry } from "./workspace";

export const MAX_MENTION_CHARS = 512 * 1024;
export const MAX_DIRECTORY_ENTRIES = 200;
export const MAX_SELECTION_CHARS = 32 * 1024;

export interface SelectionContext {
  name: string;
  text: string;
  truncated: boolean;
}

export function selectionContext(
  path: string,
  text: string,
  startLine: number,
  endLine: number,
  limit = MAX_SELECTION_CHARS,
): SelectionContext {
  const first = Math.max(1, Math.min(startLine, endLine));
  const last = Math.max(startLine, endLine);
  const name = first === last ? `${path}:${first}` : `${path}:${first}-${last}`;
  if (text.length <= limit) {
    return { name, text, truncated: false };
  }
  return {
    name,
    text: `${text.slice(0, limit)}\n\n[选区已截断]`,
    truncated: true,
  };
}

export function directoryListing(
  relative: string,
  entries: DirEntry[],
): string {
  const shown = entries.slice(0, MAX_DIRECTORY_ENTRIES);
  const lines = shown.map(
    (entry) => `${entry.isDir ? "[dir] " : ""}${entry.name}`,
  );
  const hidden = entries.length - shown.length;
  return [
    `Directory: ${relative || "."}`,
    ...lines,
    ...(hidden > 0 ? [`... ${hidden} more entries`] : []),
  ].join("\n");
}

export interface DirectoryAttachmentSummary {
  count: number;
  preview: string[];
  hidden: number;
}

export function directoryAttachmentSummary(
  text: string,
): DirectoryAttachmentSummary | null {
  const lines = text.split("\n");
  if (!lines[0]?.startsWith("Directory: ")) return null;
  const entries: string[] = [];
  let hidden = 0;
  for (const line of lines.slice(1)) {
    const more = /^\.\.\. (\d+) more entries$/.exec(line);
    if (more) {
      hidden = Number(more[1]);
      continue;
    }
    if (line.trim()) entries.push(line);
  }
  const preview = entries.slice(0, 8);
  return {
    count: entries.length + hidden,
    preview,
    hidden: entries.length - preview.length + hidden,
  };
}

export interface TruncatedMentionText {
  text: string;
  truncated: boolean;
}

export function truncateMentionText(
  text: string,
  limit = MAX_MENTION_CHARS,
): TruncatedMentionText {
  if (text.length <= limit) return { text, truncated: false };
  return { text: text.slice(0, limit), truncated: true };
}
