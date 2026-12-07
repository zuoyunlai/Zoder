import type { MentionEntry } from "./components/Composer";
import { parseMarkdownSections } from "./markdownSections";

export interface SectionMentionDeps {
  searchEntries: (query: string, limit: number) => Promise<MentionEntry[]>;
  readFile: (path: string) => Promise<string>;
}

const MAX_FILES = 20;
const MAX_SECTIONS = 30;

export async function searchMarkdownSectionMentions(
  query: string,
  deps: SectionMentionDeps,
): Promise<MentionEntry[] | null> {
  const hash = query.indexOf("#");
  if (hash < 0) return null;

  const fileQuery = query.slice(0, hash).trim();
  const headingQuery = query.slice(hash + 1).trim().toLowerCase();
  if (!fileQuery) return [];

  const files = await deps.searchEntries(fileQuery, MAX_FILES);
  const sections: MentionEntry[] = [];

  for (const file of files) {
    if (
      file.isDir ||
      !/\.(md|markdown)$/i.test(file.path) ||
      sections.length >= MAX_SECTIONS
    ) {
      continue;
    }
    try {
      const content = await deps.readFile(file.path);
      for (const section of parseMarkdownSections(content)) {
        if (
          headingQuery &&
          !`${section.title} ${section.label}`.toLowerCase().includes(headingQuery)
        ) {
          continue;
        }
        sections.push({
          name: `${file.path} › ${section.label}`,
          path: file.path,
          isDir: false,
          kind: "section",
          line: section.line,
          section,
        });
        if (sections.length >= MAX_SECTIONS) break;
      }
    } catch {
      // A file that cannot be read is skipped; other matches still show.
    }
  }

  return sections;
}
