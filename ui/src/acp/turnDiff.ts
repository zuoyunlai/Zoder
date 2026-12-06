import type { DiffFile, TranscriptItem } from "./transcript";

function turnStart(items: TranscriptItem[]): number | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (items[index].kind === "user") return index + 1;
  }
  return null;
}

export function turnDiffs(items: TranscriptItem[]): DiffFile[] {
  const start = turnStart(items);
  if (start === null) return [];
  const byPath = new Map<string, DiffFile>();
  for (let index = start; index < items.length; index += 1) {
    const item = items[index];
    if (item.kind !== "tool" || !item.diffs) continue;
    for (const diff of item.diffs) {
      const existing = byPath.get(diff.path);
      byPath.set(diff.path, {
        path: diff.path,
        oldText: existing ? existing.oldText : diff.oldText,
        newText: diff.newText,
      });
    }
  }
  return [...byPath.values()];
}
