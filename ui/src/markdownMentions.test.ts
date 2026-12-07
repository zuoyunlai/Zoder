import { describe, expect, it, vi } from "vitest";
import { searchMarkdownSectionMentions } from "./markdownMentions";

const markdown = "# Guide\n\nintro\n\n## Install\n\nsteps\n\n## Usage\n\nuse";

describe("searchMarkdownSectionMentions", () => {
  it("returns null when the query has no heading separator", async () => {
    const searchEntries = vi.fn();
    await expect(
      searchMarkdownSectionMentions("README", {
        searchEntries,
        readFile: vi.fn(),
      }),
    ).resolves.toBeNull();
    expect(searchEntries).not.toHaveBeenCalled();
  });

  it("requires a file query", async () => {
    await expect(
      searchMarkdownSectionMentions("#install", {
        searchEntries: vi.fn(),
        readFile: vi.fn(),
      }),
    ).resolves.toEqual([]);
  });

  it("lists matching markdown headings", async () => {
    const readFile = vi.fn(async () => markdown);
    const result = await searchMarkdownSectionMentions("README#ins", {
      searchEntries: async () => [
        { name: "README.md", path: "README.md", isDir: false },
        { name: "notes.txt", path: "notes.txt", isDir: false },
        { name: "docs", path: "docs", isDir: true },
      ],
      readFile,
    });

    expect(result).toEqual([
      expect.objectContaining({
        name: "README.md › Guide › Install",
        path: "README.md",
        kind: "section",
        line: 5,
        section: expect.objectContaining({ title: "Install" }),
      }),
    ]);
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(readFile).toHaveBeenCalledWith("README.md");
  });

  it("skips files that cannot be read", async () => {
    const result = await searchMarkdownSectionMentions("broken#guide", {
      searchEntries: async () => [
        { name: "broken.md", path: "broken.md", isDir: false },
      ],
      readFile: async () => {
        throw new Error("too large");
      },
    });

    expect(result).toEqual([]);
  });
});
