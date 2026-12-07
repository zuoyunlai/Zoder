export const MAX_SECTION_CHARS = 64 * 1024;

export interface MarkdownSection {
  id: string;
  level: number;
  title: string;
  line: number;
  endLine: number;
  breadcrumb: string[];
  label: string;
  text: string;
}

interface Heading {
  level: number;
  title: string;
  line: number;
  index: number;
}

function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "") || "section"
  );
}

function atxHeading(line: string): { level: number; title: string } | null {
  const match = line.match(/^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
  if (!match) return null;
  const title = match[2].trim();
  if (!title) return null;
  return { level: match[1].length, title };
}

function setextLevel(line: string): number | null {
  if (/^ {0,3}=+\s*$/.test(line)) return 1;
  if (/^ {0,3}-{3,}\s*$/.test(line)) return 2;
  return null;
}

function fenceMarker(line: string): string | null {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})/);
  return match ? match[1] : null;
}

export function parseMarkdownSections(markdown: string): MarkdownSection[] {
  const lines = markdown.split(/\r?\n/);
  const headings: Heading[] = [];
  let fence: { marker: string; size: number } | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const marker = fenceMarker(line);
    if (fence) {
      if (marker && marker[0] === fence.marker[0] && marker.length >= fence.size) {
        fence = null;
      }
      continue;
    }
    if (marker) {
      fence = { marker, size: marker.length };
      continue;
    }

    const atx = atxHeading(line);
    if (atx) {
      headings.push({ ...atx, line: index + 1, index });
      continue;
    }

    const level = setextLevel(line);
    if (level && index > 0) {
      const title = lines[index - 1].trim();
      if (
        title &&
        !atxHeading(lines[index - 1]) &&
        !setextLevel(lines[index - 1]) &&
        !fenceMarker(lines[index - 1]) &&
        !headings.some((heading) => heading.index === index - 1)
      ) {
        headings.push({ level, title, line: index, index: index - 1 });
      }
    }
  }

  const occurrences = new Map<string, number>();
  const stack: Heading[] = [];
  const sections: MarkdownSection[] = [];

  for (let position = 0; position < headings.length; position += 1) {
    const heading = headings[position];
    while (stack.length > 0 && stack[stack.length - 1].level >= heading.level) {
      stack.pop();
    }
    stack.push(heading);
    const breadcrumb = stack.map((item) => item.title);

    const slug = slugify(heading.title);
    const occurrence = (occurrences.get(slug) ?? 0) + 1;
    occurrences.set(slug, occurrence);

    let endLine = lines.length;
    for (let next = position + 1; next < headings.length; next += 1) {
      if (headings[next].level <= heading.level) {
        endLine = headings[next].line - 1;
        break;
      }
    }
    while (endLine > heading.line && lines[endLine - 1].trim() === "") {
      endLine -= 1;
    }

    sections.push({
      id: `${slug}-${occurrence}`,
      level: heading.level,
      title: heading.title,
      line: heading.line,
      endLine,
      breadcrumb,
      label: `${breadcrumb.join(" › ")}${occurrence > 1 ? ` (${occurrence})` : ""}`,
      text: lines.slice(heading.line - 1, endLine).join("\n"),
    });
  }

  return sections;
}

export interface SectionContext {
  name: string;
  text: string;
  truncated: boolean;
}

export function sectionContext(
  path: string,
  section: MarkdownSection,
  limit = MAX_SECTION_CHARS,
): SectionContext {
  const name = `${path} › ${section.label}:${section.line}-${section.endLine}`;
  if (section.text.length <= limit) {
    return { name, text: section.text, truncated: false };
  }
  return {
    name,
    text: `${section.text.slice(0, limit)}\n\n[本节已截断]`,
    truncated: true,
  };
}
