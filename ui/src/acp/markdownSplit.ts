export interface MarkdownSplit {
  stable: string;
  tail: string;
}

function fencesBalanced(text: string): boolean {
  let fences = 0;
  for (const line of text.split("\n")) {
    if (/^\s{0,3}(?:```|~~~)/.test(line)) fences += 1;
  }
  return fences % 2 === 0;
}

/** Split at the last blank line that is not inside a fenced code block. */
export function splitStableMarkdown(text: string): MarkdownSplit {
  let index = text.lastIndexOf("\n\n");
  while (index >= 0) {
    const stable = text.slice(0, index + 2);
    if (fencesBalanced(stable)) {
      return { stable, tail: text.slice(index + 2) };
    }
    index = text.lastIndexOf("\n\n", index - 1);
  }
  return { stable: "", tail: text };
}
