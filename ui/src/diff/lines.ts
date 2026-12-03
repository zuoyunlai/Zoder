export type DiffLine = {
  kind: "same" | "add" | "remove";
  text: string;
  oldLine?: number;
  newLine?: number;
};

export interface DiffResult {
  lines: DiffLine[];
  truncated: boolean;
}

const MAX_LINES = 2000;

function splitLines(text: string | undefined): string[] {
  if (!text) return [];
  return text.split("\n");
}

export function computeLineDiff(
  oldText: string | undefined,
  newText: string,
): DiffResult {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);

  if (oldLines.length > MAX_LINES || newLines.length > MAX_LINES) {
    return { lines: [], truncated: true };
  }

  const table: number[][] = Array.from({ length: oldLines.length + 1 }, () =>
    new Array<number>(newLines.length + 1).fill(0),
  );

  for (let oldIndex = oldLines.length - 1; oldIndex >= 0; oldIndex -= 1) {
    for (let newIndex = newLines.length - 1; newIndex >= 0; newIndex -= 1) {
      table[oldIndex][newIndex] =
        oldLines[oldIndex] === newLines[newIndex]
          ? table[oldIndex + 1][newIndex + 1] + 1
          : Math.max(table[oldIndex + 1][newIndex], table[oldIndex][newIndex + 1]);
    }
  }

  const lines: DiffLine[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  let oldLine = 1;
  let newLine = 1;

  while (oldIndex < oldLines.length && newIndex < newLines.length) {
    if (oldLines[oldIndex] === newLines[newIndex]) {
      lines.push({
        kind: "same",
        text: oldLines[oldIndex],
        oldLine,
        newLine,
      });
      oldIndex += 1;
      newIndex += 1;
      oldLine += 1;
      newLine += 1;
    } else if (table[oldIndex + 1][newIndex] >= table[oldIndex][newIndex + 1]) {
      lines.push({ kind: "remove", text: oldLines[oldIndex], oldLine });
      oldIndex += 1;
      oldLine += 1;
    } else {
      lines.push({ kind: "add", text: newLines[newIndex], newLine });
      newIndex += 1;
      newLine += 1;
    }
  }

  while (oldIndex < oldLines.length) {
    lines.push({ kind: "remove", text: oldLines[oldIndex], oldLine });
    oldIndex += 1;
    oldLine += 1;
  }

  while (newIndex < newLines.length) {
    lines.push({ kind: "add", text: newLines[newIndex], newLine });
    newIndex += 1;
    newLine += 1;
  }

  return { lines, truncated: false };
}
